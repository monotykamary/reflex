import AVFoundation
import AppKit
import AudioToolbox
import CoreAudio
import Foundation
import ReflexShared
import Speech

// Machine-side realtime Voice & Control engine:
// - Default ("command"): on-device streaming STT (SFSpeechRecognizer) + prosodic
//   silence commit + Benson-style speculative EarlyOpen (`/api/voice/partial`) +
//   proven 3-tier execution (`/api/voice/utterance`) via reflexd + cua-driver +
//   jev-fabric + gdp-wired.
// - Automatically switches CoreAudio input to "Reflex Microphone" whenever a
//   phone enables Mic Passthrough (zero macOS Sound Settings friction).
// - Opt-in ("live_call"): full-duplex Gemini Live / OpenAI Realtime session
//   reusing Reflex's existing Keychain decision key (zero extra BYOK), playing
//   replies over macOS audio (which Reflex Desktops streams back to the phone).

enum VoiceHotkey: String, CaseIterable, Identifiable {
    case doubleControl = "double_control"
    case doubleCommand = "double_command"
    case optionSpace = "option+space"
    case controlSpace = "control+space"
    case off = "off"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .doubleControl: return "Double-tap Control (⌃⌃)"
        case .doubleCommand: return "Double-tap Command (⌘⌘)"
        case .optionSpace: return "Option + Space (⌥Space)"
        case .controlSpace: return "Control + Space (⌃Space)"
        case .off: return "Off"
        }
    }

    var badge: String {
        switch self {
        case .doubleControl: return "⌃⌃"
        case .doubleCommand: return "⌘⌘"
        case .optionSpace: return "⌥Space"
        case .controlSpace: return "⌃Space"
        case .off: return ""
        }
    }

    static func resolve(_ raw: String) -> VoiceHotkey {
        VoiceHotkey(rawValue: raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) ?? .doubleControl
    }
}

struct VoiceDaemonSettings: Codable, Equatable {
    var enabled: Bool = true
    var mode: String = "command"
    var wakeWord: String = "reflex"
    var openMicWindowSec: Int = 90
    var speculativePrewarm: Bool = true
    var autoMicPassthrough: Bool = true
    var confirmOutbound: Bool = true
    var privacyShield: Bool = true
    var backgroundMode: Bool = true
    var showVirtualCursor: Bool = true
    var showCursorBadge: Bool = true
    var excludedApps: [String] = []
    var loopMaxSteps: Int = 25
    var loopMaxUnchanged: Int = 3
    var loopTokenBudget: Int = 500_000
    var liveCallIdleSec: Int = 120
    var liveCallVoice: String = "auto"
    var pushToTalkKey: String = VoiceHotkey.doubleControl.rawValue
    var companionHarness: String = ""
    var companionModel: String = ""
    var actionSpeed: String = "default"
    var screenShareMode: Bool = false
    var completionChime: Bool = false
    var addresseeFilter: Bool = true

    enum CodingKeys: String, CodingKey {
        case enabled
        case mode
        case wakeWord
        case openMicWindowSec
        case speculativePrewarm
        case autoMicPassthrough
        case confirmOutbound
        case privacyShield
        case backgroundMode
        case showVirtualCursor
        case showCursorBadge
        case excludedApps
        case loopMaxSteps
        case loopMaxUnchanged
        case loopTokenBudget
        case liveCallIdleSec
        case liveCallVoice
        case pushToTalkKey
        case companionHarness
        case companionModel
        case actionSpeed
        case screenShareMode
        case completionChime
        case addresseeFilter
    }

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        mode = try c.decodeIfPresent(String.self, forKey: .mode) ?? "command"
        wakeWord = try c.decodeIfPresent(String.self, forKey: .wakeWord) ?? "reflex"
        openMicWindowSec = try c.decodeIfPresent(Int.self, forKey: .openMicWindowSec) ?? 90
        speculativePrewarm = try c.decodeIfPresent(Bool.self, forKey: .speculativePrewarm) ?? true
        autoMicPassthrough = try c.decodeIfPresent(Bool.self, forKey: .autoMicPassthrough) ?? true
        confirmOutbound = try c.decodeIfPresent(Bool.self, forKey: .confirmOutbound) ?? true
        privacyShield = try c.decodeIfPresent(Bool.self, forKey: .privacyShield) ?? true
        backgroundMode = try c.decodeIfPresent(Bool.self, forKey: .backgroundMode) ?? true
        showVirtualCursor = try c.decodeIfPresent(Bool.self, forKey: .showVirtualCursor) ?? true
        showCursorBadge = try c.decodeIfPresent(Bool.self, forKey: .showCursorBadge) ?? true
        excludedApps = try c.decodeIfPresent([String].self, forKey: .excludedApps) ?? []
        loopMaxSteps = try c.decodeIfPresent(Int.self, forKey: .loopMaxSteps) ?? 25
        loopMaxUnchanged = try c.decodeIfPresent(Int.self, forKey: .loopMaxUnchanged) ?? 3
        loopTokenBudget = try c.decodeIfPresent(Int.self, forKey: .loopTokenBudget) ?? 500_000
        liveCallIdleSec = try c.decodeIfPresent(Int.self, forKey: .liveCallIdleSec) ?? 120
        liveCallVoice = try c.decodeIfPresent(String.self, forKey: .liveCallVoice) ?? "auto"
        pushToTalkKey = try c.decodeIfPresent(String.self, forKey: .pushToTalkKey) ?? VoiceHotkey.doubleControl.rawValue
        companionHarness = try c.decodeIfPresent(String.self, forKey: .companionHarness) ?? ""
        companionModel = try c.decodeIfPresent(String.self, forKey: .companionModel) ?? ""
        actionSpeed = try c.decodeIfPresent(String.self, forKey: .actionSpeed) ?? "default"
        screenShareMode = try c.decodeIfPresent(Bool.self, forKey: .screenShareMode) ?? false
        completionChime = try c.decodeIfPresent(Bool.self, forKey: .completionChime) ?? false
        addresseeFilter = try c.decodeIfPresent(Bool.self, forKey: .addresseeFilter) ?? true
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(enabled, forKey: .enabled)
        try c.encode(mode, forKey: .mode)
        try c.encode(wakeWord, forKey: .wakeWord)
        try c.encode(openMicWindowSec, forKey: .openMicWindowSec)
        try c.encode(speculativePrewarm, forKey: .speculativePrewarm)
        try c.encode(autoMicPassthrough, forKey: .autoMicPassthrough)
        try c.encode(confirmOutbound, forKey: .confirmOutbound)
        try c.encode(privacyShield, forKey: .privacyShield)
        try c.encode(backgroundMode, forKey: .backgroundMode)
        try c.encode(showVirtualCursor, forKey: .showVirtualCursor)
        try c.encode(showCursorBadge, forKey: .showCursorBadge)
        try c.encode(excludedApps, forKey: .excludedApps)
        try c.encode(loopMaxSteps, forKey: .loopMaxSteps)
        try c.encode(loopMaxUnchanged, forKey: .loopMaxUnchanged)
        try c.encode(loopTokenBudget, forKey: .loopTokenBudget)
        try c.encode(liveCallIdleSec, forKey: .liveCallIdleSec)
        try c.encode(liveCallVoice, forKey: .liveCallVoice)
        try c.encode(pushToTalkKey, forKey: .pushToTalkKey)
        try c.encode(companionHarness, forKey: .companionHarness)
        try c.encode(companionModel, forKey: .companionModel)
        try c.encode(actionSpeed, forKey: .actionSpeed)
        try c.encode(screenShareMode, forKey: .screenShareMode)
        try c.encode(completionChime, forKey: .completionChime)
        try c.encode(addresseeFilter, forKey: .addresseeFilter)
    }
}

struct VoiceAgendaItem: Equatable, Codable, Identifiable {
    let id: String
    let index: Int
    let title: String
    let status: String
    let needsConfirmation: Bool
    let confirmationReason: String?
    let previewSummary: String?
    let prestageHint: String?

    enum CodingKeys: String, CodingKey {
        case id, index, title, status, needsConfirmation, confirmationReason, previewSummary, prestageHint
    }

    init(
        id: String,
        index: Int,
        title: String,
        status: String = "pending",
        needsConfirmation: Bool = false,
        confirmationReason: String? = nil,
        previewSummary: String? = nil,
        prestageHint: String? = nil
    ) {
        self.id = id
        self.index = index
        self.title = title
        self.status = status
        self.needsConfirmation = needsConfirmation
        self.confirmationReason = confirmationReason
        self.previewSummary = previewSummary
        self.prestageHint = prestageHint
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let decodedIndex = try c.decodeIfPresent(Int.self, forKey: .index) ?? 0
        let decodedTitle = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? "\(decodedIndex)-\(decodedTitle)"
        index = decodedIndex
        title = decodedTitle
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "pending"
        needsConfirmation = try c.decodeIfPresent(Bool.self, forKey: .needsConfirmation) ?? false
        confirmationReason = try c.decodeIfPresent(String.self, forKey: .confirmationReason)
        previewSummary = try c.decodeIfPresent(String.self, forKey: .previewSummary)
        prestageHint = try c.decodeIfPresent(String.self, forKey: .prestageHint)
    }
}

struct VoiceAgendaSummary: Equatable, Codable {
    let intakeActive: Bool
    let itemCount: Int
    let flaggedCount: Int
    let items: [VoiceAgendaItem]

    enum CodingKeys: String, CodingKey {
        case intakeActive, itemCount, flaggedCount, items
    }

    init(
        intakeActive: Bool = false,
        itemCount: Int = 0,
        flaggedCount: Int = 0,
        items: [VoiceAgendaItem] = []
    ) {
        self.intakeActive = intakeActive
        self.itemCount = itemCount
        self.flaggedCount = flaggedCount
        self.items = items
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        intakeActive = try c.decodeIfPresent(Bool.self, forKey: .intakeActive) ?? false
        let decodedItems = try c.decodeIfPresent([VoiceAgendaItem].self, forKey: .items) ?? []
        items = decodedItems
        itemCount = try c.decodeIfPresent(Int.self, forKey: .itemCount) ?? decodedItems.count
        flaggedCount = try c.decodeIfPresent(Int.self, forKey: .flaggedCount) ?? decodedItems.filter(\.needsConfirmation).count
    }
}

struct VoiceClarificationSlot: Equatable, Codable {
    let controlName: String
    let currentValue: Double?
    let question: String
    let app: String

    enum CodingKeys: String, CodingKey {
        case controlName, currentValue, question, app
    }

    init(controlName: String, currentValue: Double?, question: String, app: String) {
        self.controlName = controlName
        self.currentValue = currentValue
        self.question = question
        self.app = app
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        controlName = try c.decodeIfPresent(String.self, forKey: .controlName) ?? ""
        currentValue = try c.decodeIfPresent(Double.self, forKey: .currentValue)
        question = try c.decodeIfPresent(String.self, forKey: .question) ?? ""
        app = try c.decodeIfPresent(String.self, forKey: .app) ?? ""
    }
}

struct VoiceEventItem: Codable, Identifiable, Equatable {
    let atMs: Int
    let kind: String
    let tier: String
    let summary: String
    let ms: Int
    var id: String { "\(atMs)-\(kind)-\(summary.prefix(24))" }
}

struct VoiceBackgroundPreview: Codable, Equatable {
    let app: String
    let title: String
    let imageBase64: String
    let mimeType: String
    let background: Bool
}

struct VoiceAgentReply: Decodable, Equatable {
    let pane: String
    let harness: String
    let profile: String
    let status: String
    let streaming: Bool
    let prompt: String
    let text: String
    let updatedAtMs: Int

    var harnessSpec: String {
        profile.isEmpty ? harness : "\(harness)[\(profile)]"
    }
}

struct VoiceExternalCard: Decodable, Identifiable, Equatable {
    let id: String
    let title: String
    let text: String
    let kind: String
    let pane: String
    let atMs: Int
}

struct VoiceInteractivePrompt: Decodable, Identifiable, Equatable {
    let id: String
    let title: String
    let body: String
    let options: [String]
    let pane: String
    let atMs: Int
}

struct VoiceStatusPayload: Decodable {
    let ok: Bool?
    let settings: VoiceDaemonSettings?
    let phase: String?
    let activeGoal: String?
    let activeAction: String?
    let hudStatusLine: String?
    let backgroundPreview: VoiceBackgroundPreview?
    let companionPane: String?
    let companionHarness: String?
    let companionModel: String?
    let agentReply: VoiceAgentReply?
    let hudCard: VoiceExternalCard?
    let hudPrompt: VoiceInteractivePrompt?
    let agenda: VoiceAgendaSummary?
    let pendingClarification: VoiceClarificationSlot?
    let micPassthroughActive: Bool?
    let decisionProvider: String?
    let hasDecisionKey: Bool?
    let decisionImages: Bool?
    let liveCallProvider: String?
    let liveCallAvailable: Bool?
    let events: [VoiceEventItem]?
}

struct VoiceProbeResult: Equatable {
    let tier: String
    let detail: String
    let ms: Int
}

struct VoiceHUDResponse: Identifiable, Equatable {
    enum Kind: Equatable { case success, escalated, error, info }
    let id = UUID()
    let title: String
    let message: String
    let detail: String
    let tier: String
    let ms: Int
    let kind: Kind
    var askAgentGoal: String? = nil
    var pane: String? = nil
}

struct VoiceHandoffCard: Identifiable, Equatable {
    let id = UUID()
    let title: String
    let message: String
    let reason: String
    let app: String
    let window: String
}

/// Benson-inspired reading-time dwell calculator so HUD responses stay readable
/// without lingering forever (and pause while the pointer hovers).
enum VoiceReadingTime {
    static let toNotice = 2.0
    static let wordsPerSecond = 200.0 / 60.0
    static let shortest = 3.5
    static let longest = 16.0

    static func seconds(for text: String) -> Double {
        var count = 0.0
        text.enumerateSubstrings(in: text.startIndex..., options: [.byWords, .substringNotRequired]) { _, _, _, _ in
            count += 1
        }
        let words = max(count, Double(text.count) / 8.0)
        return min(longest, max(shortest, toNotice + words / wordsPerSecond))
    }
}

struct VoiceIgnoredWhisper: Identifiable, Equatable {
    let id = UUID()
    let text: String
    let reason: String
}

/// Thread-safe bridge between CoreAudio's real-time input tap thread and
/// `@MainActor` `SFSpeechAudioBufferRecognitionRequest` lifecycle swaps.
/// Buffers up to ~1 second of audio frames while rotating recognition windows
/// so ZERO syllables are dropped between consecutive spoken sentences.
private final class SpeechRequestBox: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var isBufferingForRotation = false
    private var pendingRing: [AVAudioPCMBuffer] = []
    private let maxBuffered = 48

    func beginRotation() {
        lock.lock()
        let prev = request
        request = nil
        isBufferingForRotation = true
        pendingRing.removeAll(keepingCapacity: true)
        lock.unlock()
        prev?.endAudio()
    }

    func set(_ next: SFSpeechAudioBufferRecognitionRequest?) {
        lock.lock()
        let prev = request
        request = next
        isBufferingForRotation = false
        let replay = (next != nil) ? pendingRing : []
        pendingRing.removeAll(keepingCapacity: false)
        lock.unlock()
        prev?.endAudio()
        if let next {
            for buf in replay {
                next.append(buf)
            }
        }
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        if let current = request {
            lock.unlock()
            current.append(buffer)
            return
        }
        if isBufferingForRotation {
            if let copy = Self.copyBuffer(buffer) {
                if pendingRing.count >= maxBuffered {
                    pendingRing.removeFirst()
                }
                pendingRing.append(copy)
            }
        }
        lock.unlock()
    }

    func finish() {
        lock.lock()
        let prev = request
        request = nil
        isBufferingForRotation = false
        pendingRing.removeAll(keepingCapacity: false)
        lock.unlock()
        prev?.endAudio()
    }

    private static func copyBuffer(_ src: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let copy = AVAudioPCMBuffer(pcmFormat: src.format, frameCapacity: src.frameLength) else {
            return nil
        }
        copy.frameLength = src.frameLength
        let channels = Int(src.format.channelCount)
        if let sCh = src.floatChannelData, let dCh = copy.floatChannelData {
            let bytes = Int(src.frameLength) * MemoryLayout<Float>.size
            for c in 0..<channels {
                memcpy(dCh[c], sCh[c], bytes)
            }
            return copy
        }
        if let sCh = src.int16ChannelData, let dCh = copy.int16ChannelData {
            let bytes = Int(src.frameLength) * MemoryLayout<Int16>.size
            for c in 0..<channels {
                memcpy(dCh[c], sCh[c], bytes)
            }
            return copy
        }
        return nil
    }
}

@MainActor
final class VoiceEngine: ObservableObject {
    static let shared = VoiceEngine()

    @Published var settings = VoiceDaemonSettings()
    @Published private(set) var isListening = false
    @Published private(set) var isMuted = false
    @Published private(set) var isLiveCallActive = false
    @Published private(set) var daemonPhase = "idle"
    @Published private(set) var activeGoal: String?
    @Published private(set) var activeAction: String?
    @Published private(set) var micPassthroughActive = false
    @Published private(set) var activeInputName = "Mac Microphone"
    @Published private(set) var reflexMicInstalled = false
    @Published private(set) var decisionProvider = "typesafe"
    @Published private(set) var hasDecisionKey = false
    @Published private(set) var liveCallProvider: String?
    @Published private(set) var liveCallAvailable = false
    @Published private(set) var liveTranscript = ""
    @Published private(set) var lastPrewarmTarget: String?
    @Published private(set) var barLevels: [Double] = Array(repeating: 0.08, count: 12)
    @Published private(set) var events: [VoiceEventItem] = []
    @Published private(set) var statusError: String?
    @Published private(set) var isRunningCommand = false
    @Published private(set) var activeCommandLabel: String?
    @Published private(set) var backgroundPreview: VoiceBackgroundPreview?
    @Published private(set) var hudResponse: VoiceHUDResponse?
    @Published private(set) var pendingHandoff: VoiceHandoffCard?
    @Published private(set) var companionPane: String?
    @Published private(set) var companionHarness = ""
    @Published private(set) var companionModel = ""
    @Published private(set) var hudStatusLine: String?
    @Published private(set) var agentReply: VoiceAgentReply?
    @Published private(set) var hudCard: VoiceExternalCard?
    @Published private(set) var hudPrompt: VoiceInteractivePrompt?
    @Published private(set) var agenda: VoiceAgendaSummary?
    @Published private(set) var pendingClarification: VoiceClarificationSlot?
    @Published private(set) var ignoredWhisper: VoiceIgnoredWhisper?
    @Published private(set) var lastUserFollowUp: String?
    @Published private(set) var successFlashTick = 0
    @Published var hudHovered = false
    @Published var showFloatingHUD: Bool = {
        if UserDefaults.standard.object(forKey: "reflex.voice.showFloatingHUD") == nil { return true }
        return UserDefaults.standard.bool(forKey: "reflex.voice.showFloatingHUD")
    }() {
        didSet { UserDefaults.standard.set(showFloatingHUD, forKey: "reflex.voice.showFloatingHUD") }
    }

    private var audioEngine: AVAudioEngine?
    private var speechRecognizer: SFSpeechRecognizer?
    private let speechRequestBox = SpeechRequestBox()
    private var speechTask: SFSpeechRecognitionTask?
    private var speechFencing = SpeechRecognitionFencing()
    private var speechDelta = SpeechDeltaTracker()
    private var wedgeDetector = ActiveSpeechWedgeDetector(speechThreshold: 0.028, wedgeTimeoutSec: 2.8)
    private var lastFullTranscript = ""
    private var listeningSessionID: UInt64 = 0
    private var silenceCommitTask: Task<Void, Never>?
    private var recognitionRestartTask: Task<Void, Never>?
    private var audioWatchdogTask: Task<Void, Never>?
    private var whisperDismissTask: Task<Void, Never>?
    private var followUpDismissTask: Task<Void, Never>?
    private var audioConfigObserver: NSObjectProtocol?
    private var hasReceivedAudioFrames = false
    private var didRetryDefaultMic = false
    private var activeCommandCount = 0
    private var pollTask: Task<Void, Never>?
    private var responseDismissTask: Task<Void, Never>?
    private var prewarmClearTask: Task<Void, Never>?
    private var lastPartialSent = ""
    private var lastPartialSentAt = Date.distantPast
    private var lastAmbientTriggerAt = Date.distantPast
    private var lastLevelPushAt = Date.distantPast
    private var lastChimeAt = Date.distantPast
    private var dismissedClarificationKey: String?
    private var activeDeviceID: AudioDeviceID?
    private var resumeListeningAfterUnmute = false
    private var micOpenedByHotkey = false
    var effectiveCompanionSpec: String {
        let dedicated = settings.companionHarness.trimmingCharacters(in: .whitespacesAndNewlines)
        if !dedicated.isEmpty { return dedicated }
        let dflt = Settings.shared.harness.trimmingCharacters(in: .whitespacesAndNewlines)
        return dflt.isEmpty ? "claude" : dflt
    }
    private var hasWarmedOnce = false
    private var lastWarmAttemptAt = Date.distantPast
    private var isWarmingCompanion = false
    private var companionWasClosedByUser = false
    private var lastKnownHarnessSetting = Settings.shared.harness

    // Duplex Live Call WebSocket + audio playback state
    private var liveSocket: URLSessionWebSocketTask?
    private var liveReceiveTask: Task<Void, Never>?
    private var liveIdleTask: Task<Void, Never>?
    private var playbackEngine: AVAudioEngine?
    private var playerNode: AVAudioPlayerNode?
    private var playbackFormat: AVAudioFormat?

    private init() {
        refreshMicDriverState()
    }

    func startPollingStatus() {
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshStatus()
                let streamingReply = self?.agentReply?.streaming == true
                let hasActiveHud = self?.hudPrompt != nil || self?.hudCard != nil
                let hasLiveAgenda = self?.agenda?.intakeActive == true
                    || (self?.agenda?.items.contains { $0.status == "running" || $0.status == "in_progress" } == true)
                let fast = (self?.isRunningCommand == true) || (self?.daemonPhase != "idle") || streamingReply || hasActiveHud || hasLiveAgenda
                try? await Task.sleep(for: .milliseconds(fast ? 220 : 1800))
            }
        }
    }

    func stopPollingStatus() {
        pollTask?.cancel()
        pollTask = nil
    }

    func refreshMicDriverState() {
        reflexMicInstalled = FileManager.default.fileExists(
            atPath: MicrophoneInstaller.destination + "/Contents/Helpers/ready"
        )
    }

    func refreshStatus() async {
        refreshMicDriverState()
        let req = Client.local.request("/api/voice/status", timeout: 5)
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200,
              let payload = try? JSONDecoder().decode(VoiceStatusPayload.self, from: data)
        else { return }

        // Diff-guard every @Published assignment so unchanged 350ms status polls
        // never re-trigger SwiftUI markdown layout or NSPanel frame recalculation.
        let prevPhase = daemonPhase
        let wasStreaming = agentReply?.streaming == true

        if let s = payload.settings, s != settings { settings = s }
        if let p = payload.phase, p != daemonPhase { daemonPhase = p }
        if activeGoal != payload.activeGoal { activeGoal = payload.activeGoal }
        if activeAction != payload.activeAction { activeAction = payload.activeAction }
        if hudStatusLine != payload.hudStatusLine { hudStatusLine = payload.hudStatusLine }
        if backgroundPreview != payload.backgroundPreview { backgroundPreview = payload.backgroundPreview }
        if agenda != payload.agenda { agenda = payload.agenda }

        if let slot = payload.pendingClarification {
            let key = "\(slot.app)|\(slot.controlName)|\(slot.question)"
            if key != dismissedClarificationKey {
                if pendingClarification != slot { pendingClarification = slot }
            }
        } else {
            dismissedClarificationKey = nil
            if pendingClarification != nil { pendingClarification = nil }
        }

        let hadCompanion = companionPane != nil
        let nextPaneRaw = payload.companionPane?.trimmingCharacters(in: .whitespacesAndNewlines)
        let nextPane = (nextPaneRaw?.isEmpty == false) ? nextPaneRaw : nil
        if companionPane != nextPane { companionPane = nextPane }
        if let h = payload.companionHarness, !h.isEmpty, companionHarness != h {
            companionHarness = h
        }
        if let m = payload.companionModel, companionModel != m {
            companionModel = m
        }
        if companionPane != nil {
            hasWarmedOnce = true
            companionWasClosedByUser = false
        } else if hadCompanion {
            companionWasClosedByUser = true
        }

        // Reuse the live companion while open; if closed and the dedicated or
        // default profile/harness changes afterward, eagerly warm a fresh companion.
        let currentHarness = effectiveCompanionSpec
        if currentHarness != lastKnownHarnessSetting {
            lastKnownHarnessSetting = currentHarness
            if companionPane == nil && settings.enabled && settings.mode != "off" {
                companionWasClosedByUser = false
                warmCompanion()
            }
        } else if settings.enabled && settings.mode != "off"
                    && companionPane == nil
                    && !companionWasClosedByUser
                    && !hasWarmedOnce
                    && !isWarmingCompanion
                    && Date().timeIntervalSince(lastWarmAttemptAt) >= 5.0 {
            warmCompanion()
        }

        if let reply = payload.agentReply {
            if agentReply != reply { agentReply = reply }
        } else if agentReply?.streaming == false {
            agentReply = nil
        }

        let nowStreaming = agentReply?.streaming == true
        if (wasStreaming && !nowStreaming)
            || ((prevPhase == "running_tier1" || prevPhase == "running_agenda") && daemonPhase == "idle") {
            playCompletionChimeIfEnabled()
        }

        if hudCard != payload.hudCard { hudCard = payload.hudCard }
        if hudPrompt != payload.hudPrompt { hudPrompt = payload.hudPrompt }

        let nextPassthrough = payload.micPassthroughActive ?? false
        let passthroughChanged = nextPassthrough != micPassthroughActive
        if micPassthroughActive != nextPassthrough { micPassthroughActive = nextPassthrough }
        let nextProvider = payload.decisionProvider ?? Settings.shared.jevProvider
        if decisionProvider != nextProvider { decisionProvider = nextProvider }
        let nextHasKey = payload.hasDecisionKey ?? Settings.hasJevKey(for: decisionProvider)
        if hasDecisionKey != nextHasKey { hasDecisionKey = nextHasKey }
        if liveCallProvider != payload.liveCallProvider { liveCallProvider = payload.liveCallProvider }
        let nextLiveAvail = payload.liveCallAvailable ?? false
        if liveCallAvailable != nextLiveAvail { liveCallAvailable = nextLiveAvail }
        if let ev = payload.events {
            let rev = Array(ev.reversed())
            if events != rev { events = rev }
        }

        // Automatically switch input device to Reflex Microphone when phone mic
        // passthrough goes live ONLY if the user already turned the mic on — never
        // auto-open the microphone on launch, rollout, or reconnect.
        if passthroughChanged && settings.autoMicPassthrough && isListening {
            restartListeningForInputSwitch()
        }
        updateActiveInputLabel()
    }

    func dismissHUDResponse() {
        responseDismissTask?.cancel()
        responseDismissTask = nil
        hudResponse = nil
    }

    func dismissStatusError() {
        statusError = nil
    }

    func dismissIgnoredWhisper() {
        whisperDismissTask?.cancel()
        whisperDismissTask = nil
        ignoredWhisper = nil
    }

    func sendIgnoredWhisperAnyway() {
        guard let whisper = ignoredWhisper else { return }
        dismissIgnoredWhisper()
        submitCommand(whisper.text, addressed: true, ptt: true, listening: isListening, openMic: false)
    }

    private func showIgnoredWhisper(text: String, reason: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count >= 2 else { return }
        // Don't bother whispering for tiny filler artifacts ("um", "uh", "[silence]")
        let low = trimmed.lowercased().trimmingCharacters(in: .punctuationCharacters)
        if ["um", "uh", "hmm", "hm", "mhm", "silence"].contains(low) { return }
        whisperDismissTask?.cancel()
        let whisper = VoiceIgnoredWhisper(text: trimmed, reason: reason)
        ignoredWhisper = whisper
        whisperDismissTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(2600))
            while let self, !Task.isCancelled, self.hudHovered {
                try? await Task.sleep(for: .milliseconds(300))
            }
            guard let self, !Task.isCancelled, self.ignoredWhisper?.id == whisper.id else { return }
            self.ignoredWhisper = nil
        }
    }

    private func noteUserFollowUp(_ text: String) {
        followUpDismissTask?.cancel()
        lastUserFollowUp = text
        followUpDismissTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(6))
            guard let self, !Task.isCancelled, self.lastUserFollowUp == text else { return }
            self.lastUserFollowUp = nil
        }
    }

    func dismissHandoff() {
        pendingHandoff = nil
    }

    func confirmHandoff(approved: Bool) {
        pendingHandoff = nil
        Task { [weak self] in
            let req = Client.local.request(
                "/api/voice/confirm",
                body: ["approved": approved],
                timeout: 15
            )
            _ = try? await URLSession.shared.data(for: req)
            if approved {
                self?.triggerSuccessFlash()
            }
            await self?.refreshStatus()
        }
    }

    func dismissClarification() {
        if let slot = pendingClarification {
            dismissedClarificationKey = "\(slot.app)|\(slot.controlName)|\(slot.question)"
        }
        pendingClarification = nil
        Task {
            let req = Client.local.request("/api/voice/hud", body: ["op": "clear_clarification"], timeout: 4)
            _ = try? await URLSession.shared.data(for: req)
        }
    }

    func dispatchAgenda() {
        if isListening {
            stopListening()
        }
        Task { [weak self] in
            guard let self else { return }
            let req = Client.local.request("/api/voice/agenda/dispatch", body: [:], timeout: 30)
            if let (data, resp) = try? await URLSession.shared.data(for: req),
               (resp as? HTTPURLResponse)?.statusCode == 200,
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if let agendaObj = obj["agenda"],
                   let aData = try? JSONSerialization.data(withJSONObject: agendaObj),
                   let decoded = try? JSONDecoder().decode(VoiceAgendaSummary.self, from: aData) {
                    self.agenda = decoded
                }
                self.triggerSuccessFlash()
                await self.refreshStatus()
            } else {
                self.submitCommand("go ahead with the agenda", addressed: true, ptt: true)
            }
        }
    }

    func clearAgenda() {
        agenda = nil
        Task { [weak self] in
            let req = Client.local.request("/api/voice/agenda/clear", body: [:], timeout: 6)
            let (_, resp) = (try? await URLSession.shared.data(for: req)) ?? (Data(), URLResponse())
            if (resp as? HTTPURLResponse)?.statusCode != 200 {
                let fallback = Client.local.request(
                    "/api/voice/agenda/intake",
                    body: ["op": "clear", "clear": true],
                    timeout: 6
                )
                _ = try? await URLSession.shared.data(for: fallback)
            }
            await self?.refreshStatus()
        }
    }

    func playCompletionChimeIfEnabled() {
        guard settings.completionChime else { return }
        let now = Date()
        guard now.timeIntervalSince(lastChimeAt) >= 2.0 else { return }
        lastChimeAt = now
        NSSound(named: NSSound.Name("Glass"))?.play()
    }

    func triggerSuccessFlash() {
        successFlashTick &+= 1
    }

    func openPaneInReflex(_ pane: String) {
        let clean = pane.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        AppDelegate.current?.showPane(clean)
    }

    func warmCompanion(forceNew: Bool = false) {
        guard !isWarmingCompanion else { return }
        isWarmingCompanion = true
        lastWarmAttemptAt = Date()
        let path = forceNew ? "/api/voice/companion/reset" : "/api/voice/companion/warm"
        Task { [weak self] in
            defer { self?.isWarmingCompanion = false }
            let req = Client.local.request(path, body: [:], timeout: 15)
            guard let (data, resp) = try? await URLSession.shared.data(for: req),
                  (resp as? HTTPURLResponse)?.statusCode == 200,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  obj["ok"] as? Bool == true,
                  let self
            else { return }
            if let pane = obj["pane"] as? String, !pane.isEmpty {
                self.companionPane = pane
                self.hasWarmedOnce = true
                self.companionWasClosedByUser = false
            }
            if let h = obj["harness"] as? String, !h.isEmpty {
                self.companionHarness = h
            }
        }
    }

    func resetCompanionThread() {
        agentReply = nil
        hudResponse = nil
        hudStatusLine = nil
        warmCompanion(forceNew: true)
    }

    func closeHUDCard() {
        let id = hudCard?.id ?? ""
        hudCard = nil
        Task {
            let req = Client.local.request("/api/voice/hud", body: ["op": "close", "id": id], timeout: 5)
            _ = try? await URLSession.shared.data(for: req)
        }
    }

    func dismissAgentReply() {
        agentReply = nil
        hudStatusLine = nil
        Task {
            let req = Client.local.request("/api/voice/hud", body: ["op": "clear"], timeout: 5)
            _ = try? await URLSession.shared.data(for: req)
        }
    }

    func answerHUDPrompt(id: String, choice: String) {
        if hudPrompt?.id == id {
            hudPrompt = nil
        }
        Task { [weak self] in
            let req = Client.local.request(
                "/api/voice/hud/answer",
                body: ["id": id, "choice": choice],
                timeout: 6
            )
            _ = try? await URLSession.shared.data(for: req)
            await self?.refreshStatus()
        }
    }

    func dismissHUDPrompt() {
        guard let prompt = hudPrompt else { return }
        answerHUDPrompt(id: prompt.id, choice: "dismissed")
    }

    func focusApp(_ app: String) {
        let clean = app.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        Task {
            let req = Client.local.request(
                "/api/voice/utterance",
                body: ["text": "open \(clean)", "addressed": true, "ptt": true],
                timeout: 10
            )
            _ = try? await URLSession.shared.data(for: req)
        }
    }

    func stopActiveAction() {
        Task { [weak self] in
            guard let self else { return }
            let req = Client.local.request("/api/voice/stop", body: [:], timeout: 5)
            _ = try? await URLSession.shared.data(for: req)
            self.isRunningCommand = false
            self.activeCommandLabel = nil
            self.lastPrewarmTarget = nil
            self.daemonPhase = "idle"
            self.triggerSuccessFlash()
            await self.refreshStatus()
        }
    }

    private func showHUDResponse(_ response: VoiceHUDResponse) {
        responseDismissTask?.cancel()
        hudResponse = response
        let dwell = VoiceReadingTime.seconds(for: "\(response.title) \(response.message) \(response.detail)")
        responseDismissTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(dwell))
            while let self, !Task.isCancelled, self.hudHovered {
                try? await Task.sleep(for: .milliseconds(350))
            }
            guard let self, !Task.isCancelled, self.hudResponse?.id == response.id else { return }
            self.hudResponse = nil
        }
    }

    func saveSettings(_ next: VoiceDaemonSettings) async {
        settings = next
        guard let raw = try? JSONEncoder().encode(next),
              let dict = try? JSONSerialization.jsonObject(with: raw) as? [String: Any]
        else { return }
        let req = Client.local.request("/api/voice/config", body: dict, timeout: 6)
        if let (data, resp) = try? await URLSession.shared.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let sObj = obj["settings"],
           let sData = try? JSONSerialization.data(withJSONObject: sObj),
           let decoded = try? JSONDecoder().decode(VoiceDaemonSettings.self, from: sData) {
            settings = decoded
        }
        if !settings.enabled || settings.mode == "off" {
            stopListening()
            stopLiveCall()
        } else if companionPane == nil && effectiveCompanionSpec != lastKnownHarnessSetting {
            lastKnownHarnessSetting = effectiveCompanionSpec
            companionWasClosedByUser = false
            warmCompanion()
        }
    }

    // MARK: - Local Command Voice (Default)

    var isWaitingForUser: Bool {
        pendingHandoff != nil || hudPrompt != nil
    }

    var isAgendaIntakeActive: Bool {
        agenda?.intakeActive == true
    }

    private static func isAgendaOpener(_ text: String) -> Bool {
        let low = text.lowercased()
        let openers = [
            "whole day",
            "in one list",
            "flag anything",
            "my agenda",
            "agenda for today",
            "here's my list",
            "here is my list",
            "take down this list",
            "batch these",
            "queue these up",
            "run through my day",
        ]
        return openers.contains { low.contains($0) }
    }

    /// Hot-swap mid-task mute: pauses speech capture cleanly WITHOUT calling
    /// `/api/voice/stop` so background Companion & Agenda tasks keep running.
    func toggleMute() {
        setMuted(!isMuted)
    }

    func setMuted(_ muted: Bool) {
        if muted {
            guard !isMuted else { return }
            resumeListeningAfterUnmute = isListening || isLiveCallActive
            if isListening { stopListening() }
            if isLiveCallActive { stopLiveCall() }
            isMuted = true
        } else {
            guard isMuted else { return }
            isMuted = false
            let shouldResume = resumeListeningAfterUnmute
            resumeListeningAfterUnmute = false
            if shouldResume {
                if settings.mode == "live_call" {
                    startLiveCall()
                } else {
                    startListening()
                }
            }
        }
    }

    func toggleListening() {
        if isMuted {
            isMuted = false
            resumeListeningAfterUnmute = false
            startListening()
            return
        }
        if isListening {
            stopListening()
        } else {
            startListening()
        }
    }

    func startListening(fromHotkey: Bool = false) {
        guard !isListening else { return }
        listeningSessionID &+= 1
        let sid = listeningSessionID
        micOpenedByHotkey = fromHotkey
        triggerAmbientCapture()
        isMuted = false
        statusError = nil
        didRetryDefaultMic = false

        let speechAuthorized = SFSpeechRecognizer.authorizationStatus() == .authorized
        let micAuthorized = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        if speechAuthorized && micAuthorized {
            beginAudioAndRecognition(sessionID: sid, allowCustomDevice: true)
            return
        }

        Task { [weak self] in
            let speechOK: Bool
            if speechAuthorized {
                speechOK = true
            } else {
                speechOK = await withCheckedContinuation { cont in
                    SFSpeechRecognizer.requestAuthorization { status in
                        cont.resume(returning: status == .authorized)
                    }
                }
            }
            guard let self, sid == self.listeningSessionID else { return }
            guard speechOK else {
                self.statusError = "Grant Speech Recognition access to Reflex in System Settings."
                return
            }
            let micOK = micAuthorized ? true : await AVCaptureDevice.requestAccess(for: .audio)
            guard sid == self.listeningSessionID else { return }
            guard micOK else {
                self.statusError = "Grant Microphone access to Reflex in System Settings."
                return
            }
            self.beginAudioAndRecognition(sessionID: sid, allowCustomDevice: true)
        }
    }

    func stopListening() {
        // Invalidate generation & session FIRST so zero stale callbacks from
        // cancelled SFSpeechRecognitionTasks or in-flight auth checks can fire.
        listeningSessionID &+= 1
        speechFencing.invalidateAll()
        silenceCommitTask?.cancel()
        silenceCommitTask = nil
        recognitionRestartTask?.cancel()
        recognitionRestartTask = nil
        audioWatchdogTask?.cancel()
        audioWatchdogTask = nil
        if let obs = audioConfigObserver {
            NotificationCenter.default.removeObserver(obs)
            audioConfigObserver = nil
        }
        speechRequestBox.finish()
        speechTask?.cancel()
        speechTask = nil
        speechDelta.reset(now: Date().timeIntervalSinceReferenceDate)
        wedgeDetector.reset(now: Date().timeIntervalSinceReferenceDate)
        lastFullTranscript = ""
        if let engine = audioEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        audioEngine = nil
        activeDeviceID = nil
        hasReceivedAudioFrames = false
        isListening = false
        micOpenedByHotkey = false
        liveTranscript = ""
        lastPartialSent = ""
        barLevels = Array(repeating: 0.08, count: 12)
    }

    /// Used by the voice hotkey when pressed a second time: stops the mic and
    /// immediately dispatches whatever the user just finished speaking (if any).
    func stopListeningAndCommit() {
        let pending = liveTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
        stopListening()
        if !pending.isEmpty {
            submitCommand(pending, addressed: true, ptt: true)
        }
    }

    func stopActiveWork() async {
        silenceCommitTask?.cancel()
        liveTranscript = ""
        let req = Client.local.request("/api/voice/stop", body: [:], timeout: 5)
        _ = try? await URLSession.shared.data(for: req)
        await refreshStatus()
    }

    private func restartListeningForInputSwitch() {
        let wasHotkey = micOpenedByHotkey
        stopListening()
        startListening(fromHotkey: wasHotkey)
    }

    private func resolveSpeechRecognizer() -> SFSpeechRecognizer? {
        if let existing = speechRecognizer, existing.isAvailable {
            return existing
        }
        let preferred = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
            ?? SFSpeechRecognizer(locale: Locale.current)
            ?? SFSpeechRecognizer()
        if let preferred, preferred.isAvailable {
            speechRecognizer = preferred
            return preferred
        }
        return nil
    }

    private func makeRecognitionRequest(for recognizer: SFSpeechRecognizer) -> SFSpeechAudioBufferRecognitionRequest {
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if #available(macOS 13.0, *) {
            req.addsPunctuation = true
        }
        // Prefer on-device recognition for speed/privacy, but automatically fall
        // back to Apple's standard recognizer if on-device hits repeated errors.
        if recognizer.supportsOnDeviceRecognition && !speechFencing.forceServerFallback {
            req.requiresOnDeviceRecognition = true
        }
        return req
    }

    private func beginAudioAndRecognition(sessionID: UInt64, allowCustomDevice: Bool) {
        guard sessionID == listeningSessionID else { return }

        guard let recognizer = resolveSpeechRecognizer() else {
            statusError = "Speech Recognition is unavailable right now. Check macOS Dictation / Speech settings."
            return
        }

        let engine = AVAudioEngine()
        // If phone mic passthrough is live and auto-switch is enabled, bind the
        // AVAudioEngine input unit to Reflex Microphone only when it actually
        // exposes live input channels; otherwise use the Mac default microphone.
        if allowCustomDevice && settings.autoMicPassthrough && micPassthroughActive,
           let devID = Self.findAudioInputDevice(named: MicrophoneInstaller.name),
           Self.deviceHasInputChannels(devID),
           let au = engine.inputNode.audioUnit {
            var mutableID = devID
            let status = AudioUnitSetProperty(
                au,
                kAudioOutputUnitProperty_CurrentDevice,
                kAudioUnitScope_Global,
                0,
                &mutableID,
                UInt32(MemoryLayout<AudioDeviceID>.size)
            )
            activeDeviceID = (status == noErr) ? devID : nil
        } else {
            activeDeviceID = nil
        }
        updateActiveInputLabel()

        let inputNode = engine.inputNode
        let hwFormat = inputNode.inputFormat(forBus: 0)
        guard hwFormat.channelCount > 0 && hwFormat.sampleRate > 0 else {
            if allowCustomDevice && activeDeviceID != nil {
                beginAudioAndRecognition(sessionID: sessionID, allowCustomDevice: false)
                return
            }
            statusError = "Selected audio input is unavailable (0 channels). Check your microphone."
            stopListening()
            return
        }

        let request = makeRecognitionRequest(for: recognizer)
        speechRequestBox.set(request)
        hasReceivedAudioFrames = false

        let requestBox = speechRequestBox
        inputNode.removeTap(onBus: 0)
        // Use `format: nil` so AVAudioEngine binds natively to the live hardware
        // input bus format — preventing silent zero-buffer taps and CoreAudio
        // format-mismatch failures after OFF -> ON toggles or device switches.
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buffer, _ in
            guard buffer.frameLength > 0 else { return }
            requestBox.append(buffer)
            let rms = Self.computeRMS(buffer)
            Task { @MainActor [weak self] in
                guard let self, self.isListening else { return }
                self.hasReceivedAudioFrames = true
                self.pushLevel(rms)
            }
        }

        do {
            engine.prepare()
            try engine.start()
            audioEngine = engine
            isListening = true
            statusError = nil
            startRecognitionTask(recognizer: recognizer, request: request)

            // Recover cleanly if macOS changes default audio input mid-session
            // (e.g. AirPods connect/disconnect, Bluetooth profile switch).
            if let oldObs = audioConfigObserver {
                NotificationCenter.default.removeObserver(oldObs)
            }
            audioConfigObserver = NotificationCenter.default.addObserver(
                forName: .AVAudioEngineConfigurationChange,
                object: engine,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self, self.isListening else { return }
                    self.restartListeningForInputSwitch()
                }
            }

            // Watchdog: verify real audio frames actually arrive within 1.8s.
            // If zero frames arrive (e.g. dead custom device binding), retry once
            // on the Mac default mic before surfacing a clear error in the HUD.
            audioWatchdogTask?.cancel()
            audioWatchdogTask = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(1800))
                guard let self, !Task.isCancelled, self.isListening, self.listeningSessionID == sessionID else { return }
                if !self.hasReceivedAudioFrames {
                    if !self.didRetryDefaultMic {
                        self.didRetryDefaultMic = true
                        let wasHotkey = self.micOpenedByHotkey
                        self.stopListening()
                        self.listeningSessionID &+= 1
                        let retrySid = self.listeningSessionID
                        self.micOpenedByHotkey = wasHotkey
                        self.beginAudioAndRecognition(sessionID: retrySid, allowCustomDevice: false)
                    } else {
                        self.statusError = "No microphone audio captured. Check macOS Microphone permission or input device."
                    }
                }
            }
        } catch {
            if allowCustomDevice && activeDeviceID != nil {
                beginAudioAndRecognition(sessionID: sessionID, allowCustomDevice: false)
                return
            }
            statusError = "Could not start audio input: \(error.localizedDescription)"
            stopListening()
        }
    }

    private func startRecognitionTask(
        recognizer: SFSpeechRecognizer,
        request: SFSpeechAudioBufferRecognitionRequest
    ) {
        let gen = speechFencing.beginNextGeneration()
        let nowSec = Date().timeIntervalSinceReferenceDate
        speechDelta.reset(now: nowSec)
        wedgeDetector.reset(now: nowSec)
        lastFullTranscript = ""
        let wasOnDevice = request.requiresOnDeviceRecognition
        let oldTask = speechTask
        speechTask = nil
        oldTask?.cancel()

        speechTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor [weak self] in
                guard let self, self.isListening, self.speechFencing.isCurrent(gen) else { return }
                if let result {
                    let full = result.bestTranscription.formattedString
                    if !full.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        self.speechFencing.noteTranscriptionProgress()
                        self.wedgeDetector.noteTranscript(full, now: Date().timeIntervalSinceReferenceDate)
                    }
                    self.handlePartial(full, isFinal: result.isFinal)
                    if result.isFinal && self.isListening && self.speechFencing.isCurrent(gen) {
                        self.scheduleRecognitionRestart(delayMs: 140)
                    }
                    return
                }
                if error != nil, let backoffMs = self.speechFencing.noteError(for: gen, wasOnDevice: wasOnDevice) {
                    self.scheduleRecognitionRestart(delayMs: backoffMs)
                }
            }
        }
    }

    private func scheduleRecognitionRestart(delayMs: UInt64) {
        recognitionRestartTask?.cancel()
        // Buffer live audio frames into the ring during the settle gap so zero
        // spoken syllables are lost while rotating Apple Speech's task.
        speechRequestBox.beginRotation()
        let oldTask = speechTask
        speechTask = nil
        oldTask?.cancel()
        let sid = listeningSessionID
        recognitionRestartTask = Task { [weak self] in
            if delayMs > 0 {
                try? await Task.sleep(for: .milliseconds(delayMs))
            }
            guard let self, !Task.isCancelled, self.isListening, self.listeningSessionID == sid else { return }
            self.restartRecognitionWindow()
        }
    }

    private func restartRecognitionWindow(forceNewRecognizer: Bool = false) {
        recognitionRestartTask?.cancel()
        recognitionRestartTask = nil
        guard isListening else { return }
        if forceNewRecognizer {
            speechRecognizer = nil
        }
        guard let recognizer = resolveSpeechRecognizer() else { return }
        let nextReq = makeRecognitionRequest(for: recognizer)
        speechRequestBox.set(nextReq)
        startRecognitionTask(recognizer: recognizer, request: nextReq)
    }

    private func handlePartial(_ fullText: String, isFinal: Bool) {
        lastFullTranscript = fullText
        let trimmed = speechDelta.liveDelta(from: fullText)
        guard !trimmed.isEmpty else { return }
        dismissIgnoredWhisper()
        liveTranscript = trimmed

        // Speculative EarlyOpen while the user is still speaking (Benson/Skydive
        // mid-sentence launch: user manually opened the mic, so addressed = true!).
        if settings.speculativePrewarm && !isFinal {
            let now = Date()
            if trimmed != lastPartialSent && now.timeIntervalSince(lastPartialSentAt) >= 0.25 {
                lastPartialSent = trimmed
                lastPartialSentAt = now
                Task { [weak self] in
                    await self?.sendPartial(trimmed)
                }
            }
        }

        silenceCommitTask?.cancel()
        if isFinal {
            commitUtterance(trimmed, fullTranscript: fullText, forceRotate: true)
            return
        }
        // Natural phrase-aware silence commit so pauses/breaths mid-sentence
        // don't cut off speech, while crisp stop/confirm words stay snappy.
        let lowerWords = trimmed
            .lowercased()
            .split(whereSeparator: \.isWhitespace)
            .map { $0.trimmingCharacters(in: CharacterSet.punctuationCharacters) }
        let lastWord = lowerWords.last ?? ""
        let instantCommands: Set<String> = [
            "stop", "cancel", "abort", "undo", "copy", "paste",
            "yes", "confirm", "no", "ok", "okay", "refresh", "reload",
        ]
        let trailingConnectors: Set<String> = [
            "the", "a", "an", "to", "in", "on", "of", "for", "with", "about",
            "from", "into", "and", "or", "but", "my", "this", "that", "these",
            "those", "latest", "open", "click", "press", "type", "search",
            "uh", "uhh", "um", "umm", "er", "erm", "like", "then",
        ]
        let hardStopWords: Set<String> = ["stop", "cancel", "abort"]
        let agendaConsolidation = isAgendaIntakeActive || Self.isAgendaOpener(trimmed)
        let delayMs: UInt64
        if lowerWords.count <= 2 && hardStopWords.contains(lastWord) {
            delayMs = 600
        } else if agendaConsolidation {
            // Extended 3.0s silence window during Monologue Consolidation Mode so
            // multi-item spoken agendas are never split mid-thought.
            delayMs = 3000
        } else if lowerWords.count <= 2 && instantCommands.contains(lastWord) {
            delayMs = 620
        } else if trailingConnectors.contains(lastWord) {
            delayMs = 1850
        } else {
            delayMs = 1250
        }
        let snapshotFull = fullText
        silenceCommitTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(delayMs))
            guard !Task.isCancelled else { return }
            self?.commitUtterance(trimmed, fullTranscript: snapshotFull, forceRotate: false)
        }
    }

    private static func currentCursorXY() -> [Int]? {
        guard let primary = NSScreen.screens.first else { return nil }
        let pt = NSEvent.mouseLocation
        let x = Int(pt.x.rounded())
        let y = Int((primary.frame.height - pt.y).rounded())
        return [x, y]
    }

    /// Fire-and-forget ambient context capture triggered on HUD open (`⌃⌃`) or
    /// mic start so screen/URL/cursor context is already warm when the user finishes speaking.
    func triggerAmbientCapture() {
        let now = Date()
        guard now.timeIntervalSince(lastAmbientTriggerAt) >= 0.9 else { return }
        lastAmbientTriggerAt = now
        var body: [String: Any] = [:]
        if let xy = Self.currentCursorXY() {
            body["cursor"] = xy
        }
        Task {
            let req = Client.local.request("/api/voice/ambient", body: body, timeout: 3)
            _ = try? await URLSession.shared.data(for: req)
        }
    }

    private func sendPartial(_ text: String) async {
        let req = Client.local.request(
            "/api/voice/partial",
            body: ["text": text, "addressed": true, "ptt": micOpenedByHotkey],
            timeout: 3
        )
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              obj["prewarmed"] as? Bool == true,
              let target = obj["target"] as? String
        else { return }
        lastPrewarmTarget = target
        prewarmClearTask?.cancel()
        prewarmClearTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            if self?.lastPrewarmTarget == target { self?.lastPrewarmTarget = nil }
        }
    }

    /// Unified entry point for both spoken utterances and typed HUD commands.
    func submitCommand(
        _ raw: String,
        addressed: Bool = true,
        ptt: Bool = false,
        listening: Bool? = nil,
        openMic: Bool? = nil,
        midTaskRunning: Bool? = nil
    ) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let isListeningNow = listening ?? isListening
        let isOpenMicNow = openMic ?? !micOpenedByHotkey
        let isMidTaskNow = midTaskRunning ?? (daemonPhase != "idle" || isRunningCommand || agentReply?.streaming == true)
        let hasReplyNow = agentReply != nil
        let isReplyStreamingNow = agentReply?.streaming == true
        statusError = nil
        pendingHandoff = nil
        responseDismissTask?.cancel()
        hudResponse = nil
        activeCommandCount += 1
        isRunningCommand = true
        activeCommandLabel = trimmed

        Task { [weak self] in
            guard let self else { return }
            defer {
                self.activeCommandCount = max(0, self.activeCommandCount - 1)
                if self.activeCommandCount == 0 {
                    self.isRunningCommand = false
                    self.activeCommandLabel = nil
                    self.lastPrewarmTarget = nil
                }
            }
            let req = Client.local.request(
                "/api/voice/utterance",
                body: [
                    "text": trimmed,
                    "addressed": addressed,
                    "ptt": ptt,
                    "listening": isListeningNow,
                    "openMic": isOpenMicNow,
                    "midTaskRunning": isMidTaskNow,
                    "hasActiveReply": hasReplyNow,
                    "replyStreaming": isReplyStreamingNow,
                ],
                timeout: 120
            )
            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
                guard code == 200, obj["ok"] as? Bool == true else {
                    let err = obj["error"] as? String ?? "Command failed (HTTP \(code))"
                    self.showHUDResponse(VoiceHUDResponse(
                        title: "Couldn't run command",
                        message: err,
                        detail: "",
                        tier: "error",
                        ms: 0,
                        kind: .error
                    ))
                    await self.refreshStatus()
                    return
                }
                await self.handleCommandResponse(trimmed: trimmed, obj: obj)
            } catch {
                self.showHUDResponse(VoiceHUDResponse(
                    title: "Connection error",
                    message: error.localizedDescription,
                    detail: "",
                    tier: "error",
                    ms: 0,
                    kind: .error
                ))
            }
            await self.refreshStatus()
        }
    }

    private func decodeAgenda(from obj: [String: Any]) -> VoiceAgendaSummary? {
        guard let agendaObj = obj["agenda"],
              let data = try? JSONSerialization.data(withJSONObject: agendaObj),
              let decoded = try? JSONDecoder().decode(VoiceAgendaSummary.self, from: data)
        else { return nil }
        return decoded
    }

    private func formatAgendaPreviewMessage(from obj: [String: Any], decodedAgenda: VoiceAgendaSummary?) -> String {
        if let preview = obj["preview"] as? String, !preview.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return preview
        }
        if let summary = obj["summary"] as? String, !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return summary
        }
        if let items = decodedAgenda?.items, !items.isEmpty {
            return items.enumerated().map { idx, item in
                let num = String(format: "%02d", item.index > 0 ? item.index : idx + 1)
                let flag = item.needsConfirmation ? " [confirm]" : ""
                return "\(num). \(item.title)\(flag)"
            }.joined(separator: "\n")
        }
        if let rawItems = obj["items"] as? [[String: Any]], !rawItems.isEmpty {
            return rawItems.enumerated().map { idx, d in
                let n = (d["index"] as? Int) ?? (idx + 1)
                let num = String(format: "%02d", n)
                let title = (d["title"] as? String) ?? ""
                let flag = (d["needsConfirmation"] as? Bool == true) ? " [confirm]" : ""
                return "\(num). \(title)\(flag)"
            }.joined(separator: "\n")
        }
        return "Agenda ready."
    }

    private func handleCommandResponse(trimmed: String, obj: [String: Any]) async {
        let tier = obj["tier"] as? String ?? "ignored"
        let ms = obj["ms"] as? Int ?? 0

        // Ignored side-chatter / addressee-filtered speech: show ultra-subtle
        // 2.6s whisper with 1-click "Send ↵" rescue so the user NEVER thinks
        // their mic broke, while keeping execution completely silent & $0.
        if tier == "ignored" {
            let reason = (obj["reason"] as? String) ?? "side_chatter"
            showIgnoredWhisper(text: trimmed, reason: reason)
            return
        }

        // Parameter-readback confirmation (top-level or nested under result).
        let nestedResult = obj["result"] as? [String: Any]
        let requiresReadback = (obj["requiresReadback"] as? Bool == true)
            || (nestedResult?["requiresReadback"] as? Bool == true)
        if requiresReadback {
            let src = (obj["requiresReadback"] as? Bool == true) ? obj : (nestedResult ?? obj)
            let summary = (src["readbackSummary"] as? String)
                ?? (src["summary"] as? String)
                ?? (src["message"] as? String)
                ?? (src["parameters"] as? String)
                ?? trimmed
            let app = (src["app"] as? String) ?? ""
            let window = (src["window"] as? String) ?? ""
            let title = (src["title"] as? String) ?? "Confirm action parameters"
            pendingHandoff = VoiceHandoffCard(
                title: title,
                message: summary,
                reason: "parameter_readback",
                app: app,
                window: window
            )
            return
        }

        if tier == "clarify" {
            let src = (obj["clarification"] as? [String: Any])
                ?? (obj["pendingClarification"] as? [String: Any])
                ?? obj
            let controlName = (src["controlName"] as? String) ?? ""
            let currentValue: Double? = {
                if let d = src["currentValue"] as? Double { return d }
                if let n = src["currentValue"] as? NSNumber { return n.doubleValue }
                return nil
            }()
            let question = (src["question"] as? String)
                ?? (src["message"] as? String)
                ?? "What value would you like?"
            let app = (src["app"] as? String) ?? ""
            dismissedClarificationKey = nil
            pendingClarification = VoiceClarificationSlot(
                controlName: controlName,
                currentValue: currentValue,
                question: question,
                app: app
            )
            return
        }

        if tier == "agenda_preview" {
            let decodedAgenda = decodeAgenda(from: obj)
            if let decodedAgenda, agenda != decodedAgenda {
                agenda = decodedAgenda
            }
            let previewMsg = formatAgendaPreviewMessage(from: obj, decodedAgenda: decodedAgenda)
            let count = decodedAgenda?.itemCount ?? (obj["itemCount"] as? Int ?? 0)
            let flagged = decodedAgenda?.flaggedCount ?? (obj["flaggedCount"] as? Int ?? 0)
            let detail = flagged > 0
                ? "\(count) items · \(flagged) flagged for confirmation"
                : (count > 0 ? "\(count) items ready" : "")
            showHUDResponse(VoiceHUDResponse(
                title: "Agenda Preview",
                message: previewMsg,
                detail: detail,
                tier: tier,
                ms: ms,
                kind: .info
            ))
            return
        }

        if tier == "blocked" {
            let title = (obj["title"] as? String) ?? "Blocked by Privacy Mode"
            let msg = (obj["message"] as? String)
                ?? (obj["reason"] as? String)
                ?? "Blocked while Screen-Share Privacy Mode is active."
            showHUDResponse(VoiceHUDResponse(
                title: title,
                message: msg,
                detail: "",
                tier: tier,
                ms: ms,
                kind: .error
            ))
            return
        }

        // Non-ignored, non-clarify response supersedes any stale clarification strip.
        pendingClarification = nil

        if tier == "abort" {
            triggerSuccessFlash()
            return
        }

        // Benson quiet UX: routine deterministic actions complete silently
        // with just a subtle emerald orb pulse — no popup notification card.
        if tier == "tier0" {
            triggerSuccessFlash()
            return
        }

        if tier == "tier1", let result = obj["result"] as? [String: Any] {
            let status = result["status"] as? String ?? "completed"
            let app = result["app"] as? String ?? ""
            let window = result["window"] as? String ?? ""
            let reason = result["reason"] as? String ?? ""
            let actions = result["actions"] as? [[String: Any]] ?? []

            if status == "handoff_human" {
                let isPrivacy = reason == "privacy_shield"
                let title = isPrivacy ? "Privacy Shield paused control" : "Paused for your confirmation"
                let whereStr = [app, window].filter { !$0.isEmpty }.joined(separator: " · ")
                let msg = isPrivacy
                    ? "Protected screen detected\(whereStr.isEmpty ? "" : " (\(whereStr))"). Nothing was sent to a model."
                    : "This step looks like an outbound, sensitive, or destructive action\(whereStr.isEmpty ? "" : " in \(whereStr)"). Take over directly when ready."
                pendingHandoff = VoiceHandoffCard(
                    title: title,
                    message: msg,
                    reason: reason,
                    app: app,
                    window: window
                )
                return
            }

            // Benson quiet UX: successful GUI click/control completes silently.
            if status == "completed" {
                triggerSuccessFlash()
                if actions.count >= 2 {
                    playCompletionChimeIfEnabled()
                }
                return
            }

            if status == "escalate_agent" {
                let trace = result["worldTrace"] as? [String: Any]
                let surprises = trace?["surprises"] as? [String] ?? []
                let hint = surprises.last ?? Self.humanizeEscalationReason(reason)
                let executedAnyOk = actions.contains { ($0["ok"] as? Bool) == true }

                // Authoritative verdict from reflexd's kernel-proved `gdp-wired`
                // `VoiceEscalationGate` (with matching local fallback if absent).
                let gateObj = result["escalationGate"] as? [String: Any]
                let allowHandoff = (gateObj?["allowTier2Handoff"] as? Bool)
                    ?? (!Self.isPureGuiCommand(trimmed) && (reason == "needs_generation" || !executedAnyOk))
                let requireStateful = (gateObj?["requireStatefulHandoff"] as? Bool)
                    ?? (allowHandoff && executedAnyOk)
                let attachFreshScreen = (gateObj?["attachFreshScreen"] as? Bool)
                    ?? (allowHandoff && !executedAnyOk)
                let silentFinish = (gateObj?["silentFinish"] as? Bool)
                    ?? (!allowHandoff && executedAnyOk)

                if !allowHandoff {
                    if silentFinish {
                        triggerSuccessFlash()
                    } else if !executedAnyOk {
                        // Never silently swallow a 0-step GUI miss: clearly tell the user
                        // what wasn't found so it never feels like voice was ignored!
                        showHUDResponse(VoiceHUDResponse(
                            title: "Couldn't find target on screen",
                            message: trimmed,
                            detail: hint,
                            tier: "tier1",
                            ms: ms,
                            kind: .info,
                            askAgentGoal: trimmed
                        ))
                    }
                    return
                }

                let handoff: [String: Any]?
                if requireStateful {
                    let completedSteps: [String] = actions.flatMap { step -> [String] in
                        guard (step["ok"] as? Bool) == true else { return [] }
                        if let ls = step["labels"] as? [String] { return ls }
                        if let l = step["label"] as? String, !l.isEmpty { return [l] }
                        return []
                    }
                    let screenText = result["screenText"] as? String ?? ""
                    handoff = (!completedSteps.isEmpty || !screenText.isEmpty)
                        ? [
                            "completedSteps": completedSteps,
                            "app": app,
                            "window": window,
                            "screenText": screenText,
                        ]
                        : nil
                } else {
                    handoff = nil
                }

                await dispatchToReflexAgent(
                    goal: trimmed,
                    detail: hint,
                    ms: ms,
                    attachScreen: attachFreshScreen || (requireStateful && handoff == nil),
                    handoff: handoff
                )
                return
            }

            if status == "cancelled" {
                triggerSuccessFlash()
                return
            }

            triggerSuccessFlash()
            return
        }

        if tier == "tier2", let goal = obj["goal"] as? String, !goal.isEmpty {
            let reason = Self.humanizeEscalationReason(obj["reason"] as? String ?? "needs_generation")
            let attachScreen = (obj["attachScreen"] as? Bool)
                ?? ((obj["intent"] as? String) == "screen_question")
            await dispatchToReflexAgent(
                goal: goal,
                detail: reason,
                ms: ms,
                attachScreen: attachScreen,
                handoff: nil
            )
        }
    }

    private static func isPureGuiCommand(_ raw: String) -> Bool {
        let low = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let hasGenerationVerb = [
            "write ", "draft ", "compose ", "summarize ", "summarise ",
            "explain ", "reply ", "answer ", "refactor ", "fix ", "debug ",
        ].contains { low.contains($0) }
        if hasGenerationVerb { return false }
        let prefixes = [
            "click ", "tap ", "press ", "select ", "hit ", "toggle ",
            "check ", "uncheck ", "close ", "dismiss ", "minimize ",
            "maximize ", "expand ", "collapse ", "switch to ", "focus ",
        ]
        return prefixes.contains { low.hasPrefix($0) }
    }

    /// Explicit user-triggered handoff from a HUD card's "Ask Companion" button.
    func handoffToReflexAgent(_ goal: String) {
        let trimmed = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        dismissHUDResponse()
        Task { [weak self] in
            await self?.dispatchToReflexAgent(
                goal: trimmed,
                detail: "Handed off from HUD",
                ms: 0,
                attachScreen: true,
                handoff: nil
            )
        }
    }

    /// Quietly dispatch a conversational / reasoning turn to either a strongly
    /// matched active Reflex session or our warm auto-trusted Voice Companion.
    /// The HUD stays collapsed and silent until the agent actually writes text
    /// or posts a HUD card.
    private func dispatchToReflexAgent(
        goal: String,
        detail: String,
        ms: Int,
        attachScreen: Bool = false,
        handoff: [String: Any]? = nil
    ) async {
        var explicitPane: String? = nil
        // Keep screen-grounded questions and stateful GUI handoffs on the warm
        // Companion (which has `.screen.jpg` access in `~/.reflex/voice-workspace`).
        if !attachScreen && handoff == nil,
           let res = try? await Client.local.route(goal, dry: true),
           res.ok,
           res.route?.decision == "go",
           res.route?.action?.type == "send",
           let pane = res.route?.action?.pane,
           !pane.isEmpty {
            explicitPane = pane
        }

        var body: [String: Any] = ["text": goal]
        if let pane = explicitPane {
            body["pane"] = pane
        }
        if attachScreen {
            body["attachScreen"] = true
            if let xy = Self.currentCursorXY() {
                body["cursor"] = xy
            }
        }
        if let handoff {
            body["handoff"] = handoff
        }
        let req = Client.local.request("/api/voice/companion/send", body: body, timeout: 25)
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
            if code == 200, obj["ok"] as? Bool == true {
                if let pane = obj["pane"] as? String, !pane.isEmpty, explicitPane == nil {
                    companionPane = pane
                    hasWarmedOnce = true
                    companionWasClosedByUser = false
                }
                if let spec = obj["harness"] as? String, !spec.isEmpty, explicitPane == nil {
                    companionHarness = spec
                }
                await refreshStatus()
                return
            }
            let err = obj["error"] as? String ?? "Companion unavailable (HTTP \(code))"
            statusError = err
        } catch {
            statusError = error.localizedDescription
        }
    }

    private static func humanizeTier0Action(_ raw: String, fallback: String) -> String {
        if raw.hasPrefix("OpenApp(") {
            let name = raw.dropFirst("OpenApp(".count).dropLast().trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            return "Opened \(name)"
        }
        if raw.hasPrefix("OpenUrl(") {
            let url = raw.dropFirst("OpenUrl(".count).dropLast().trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            return "Opened \(url.replacingOccurrences(of: "https://", with: ""))"
        }
        if raw.hasPrefix("Scroll") { return "Scrolled" }
        if raw.hasPrefix("Hotkey") { return "Sent shortcut" }
        if raw.hasPrefix("PressKey") { return "Pressed key" }
        if raw.hasPrefix("Dictate") { return "Typed dictation" }
        return fallback
    }

    private static func humanizeEscalationReason(_ reason: String) -> String {
        switch reason {
        case "needs_generation": return "Needs full Reflex agent reasoning or writing."
        case "cycle_stuck": return "Detected a repeating loop and stopped safely."
        case "no_op_stuck", "all_candidates_banned": return "Control had no visible effect; stopped to avoid a loop."
        case "low_confidence": return "Screen was ambiguous — handed off rather than guessing."
        case "budget_exhausted", "step_limit_reached": return "Reached step/token safety cap."
        default: return reason.replacingOccurrences(of: "_", with: " ")
        }
    }

    private func commitUtterance(_ text: String, fullTranscript: String? = nil, forceRotate: Bool = false) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }

        let wasHotkey = micOpenedByHotkey
        let wasListening = isListening
        let wasOpenMic = !micOpenedByHotkey
        let wasMidTask = daemonPhase != "idle" || isRunningCommand || agentReply?.streaming == true
        let lowerClean = clean.lowercased().trimmingCharacters(in: .punctuationCharacters)
        let isHardStop = ["stop", "cancel", "abort"].contains(lowerClean)

        silenceCommitTask?.cancel()
        silenceCommitTask = nil
        liveTranscript = ""
        lastPartialSent = ""

        if agentReply != nil && !isHardStop {
            noteUserFollowUp(clean)
        }

        // Keep the SAME SFSpeechRecognitionTask 100% HOT across consecutive spoken
        // sentences using SpeechDeltaTracker so the next syllable is captured with
        // ZERO teardown gap and ZERO cancel storm. Only perform a ring-buffered
        // graceful rotation when approaching Apple's 60s limit, long buffer, or isFinal.
        let full = fullTranscript ?? lastFullTranscript
        let shouldRotate = forceRotate
            || speechDelta.markCommitted(fullTranscript: full, now: Date().timeIntervalSinceReferenceDate)
        if isListening && shouldRotate {
            scheduleRecognitionRestart(delayMs: 140)
        }

        // Monologue Consolidation Mode: stream agenda chunks to `/api/voice/agenda/intake`
        // until the daemon signals `closedIntake == true` or the user stops/mutes.
        if !isHardStop && (isAgendaIntakeActive || Self.isAgendaOpener(clean)) {
            submitAgendaIntake(clean)
            return
        }

        // The user manually opened the mic (hotkey or mic button), so treat as addressed.
        submitCommand(
            clean,
            addressed: true,
            ptt: wasHotkey,
            listening: wasListening,
            openMic: wasOpenMic,
            midTaskRunning: wasMidTask
        )
    }

    private func submitAgendaIntake(_ clean: String) {
        Task { [weak self] in
            guard let self else { return }
            let req = Client.local.request(
                "/api/voice/agenda/intake",
                body: ["text": clean, "listening": true],
                timeout: 30
            )
            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
                guard code == 200, obj["ok"] as? Bool == true else {
                    await self.refreshStatus()
                    return
                }
                if let decodedAgenda = self.decodeAgenda(from: obj), self.agenda != decodedAgenda {
                    self.agenda = decodedAgenda
                }
                let closedIntake = obj["closedIntake"] as? Bool == true
                if closedIntake && self.isListening {
                    self.stopListening()
                }
                if let tier = obj["tier"] as? String,
                   ["agenda_preview", "clarify", "blocked", "abort"].contains(tier)
                    || (obj["requiresReadback"] as? Bool == true) {
                    await self.handleCommandResponse(trimmed: clean, obj: obj)
                }
            } catch {
                // Keep listening gracefully on transient intake error; user can stop/mute anytime.
            }
            await self.refreshStatus()
        }
    }

    /// Dry-run test for the Settings › Voice & Control interactive tester.
    func probeUtterance(_ text: String) async -> VoiceProbeResult? {
        let req = Client.local.request(
            "/api/voice/utterance",
            body: ["text": text, "addressed": true, "dryRun": true],
            timeout: 10
        )
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        let tier = obj["tier"] as? String ?? "ignored"
        let ms = obj["ms"] as? Int ?? 0
        let detail: String
        if let action = obj["action"] as? String {
            detail = "Deterministic fast-path: \(action)"
        } else if tier == "tier1" {
            detail = "Tier-0.5 exact AX click or bounded jev-fabric + gdp-wired loop"
        } else if tier == "tier2" {
            let reason = obj["reason"] as? String ?? "needs_generation"
            let withScreen = (obj["attachScreen"] as? Bool) == true ? " + grounded screen snapshot" : ""
            detail = "Warm Reflex Companion (\(reason)\(withScreen))"
        } else if tier == "abort" {
            detail = "Immediate hard-stop of active CUA loop & speculative calls"
        } else {
            detail = "Ignored (not addressed or disabled)"
        }
        return VoiceProbeResult(tier: tier, detail: detail, ms: ms)
    }

    // MARK: - Opt-in Duplex Live Call (Gemini Live / OpenAI Realtime)

    func toggleLiveCall() {
        if isLiveCallActive {
            stopLiveCall()
        } else {
            startLiveCall()
        }
    }

    func startLiveCall() {
        guard !isLiveCallActive else { return }
        isMuted = false
        statusError = nil
        let provider = liveCallProvider ?? (["gemini", "openai"].contains(Settings.shared.jevProvider) ? Settings.shared.jevProvider : nil)
        guard let provider else {
            statusError = "Select Gemini Decision or OpenAI Decisions in Settings › Routing to unlock Live Call."
            return
        }
        let keyStatus = Settings.readJevKeyStatus(for: provider)
        guard let apiKey = keyStatus.key, !apiKey.isEmpty else {
            statusError = "No saved \(provider.capitalized) API key found in Keychain (Settings › Routing)."
            return
        }

        // Pause local Command Voice capture while Duplex Live Call owns the mic.
        if isListening { stopListening() }

        let request: URLRequest
        if provider == "gemini" {
            guard let url = URL(string: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=\(apiKey)") else {
                statusError = "Invalid Gemini Live endpoint."
                return
            }
            request = URLRequest(url: url)
        } else {
            guard let url = URL(string: "wss://api.openai.com/v1/realtime?model=gpt-realtime") else {
                statusError = "Invalid OpenAI Realtime endpoint."
                return
            }
            var r = URLRequest(url: url)
            r.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
            r.setValue("realtime=v1", forHTTPHeaderField: "OpenAI-Beta")
            request = r
        }

        let ws = URLSession.shared.webSocketTask(with: request)
        liveSocket = ws
        ws.resume()
        isLiveCallActive = true
        daemonPhase = "live_call"

        sendLiveCallSetup(ws: ws, provider: provider)
        startLiveCallAudioCapture(ws: ws, provider: provider)
        startLiveCallReceiveLoop(ws: ws, provider: provider)
        resetLiveCallIdleTimer()
    }

    func stopLiveCall() {
        liveIdleTask?.cancel()
        liveIdleTask = nil
        liveReceiveTask?.cancel()
        liveReceiveTask = nil
        liveSocket?.cancel(with: .goingAway, reason: nil)
        liveSocket = nil
        if let engine = audioEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            audioEngine = nil
        }
        playerNode?.stop()
        playbackEngine?.stop()
        playerNode = nil
        playbackEngine = nil
        isLiveCallActive = false
        daemonPhase = "idle"
        barLevels = Array(repeating: 0.08, count: 12)
    }

    private func resetLiveCallIdleTimer() {
        liveIdleTask?.cancel()
        let idleSec = max(30, settings.liveCallIdleSec)
        liveIdleTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(idleSec))
            guard !Task.isCancelled else { return }
            self?.stopLiveCall()
        }
    }

    private func sendLiveCallSetup(ws: URLSessionWebSocketTask, provider: String) {
        let payload: [String: Any]
        if provider == "gemini" {
            payload = [
                "setup": [
                    "model": "models/gemini-2.5-flash-native-audio-preview",
                    "generationConfig": ["responseModalities": ["AUDIO"]],
                    "systemInstruction": [
                        "parts": [[
                            "text": "You are Reflex Live on the user's computer. Keep replies brief and natural. Use reflex_cua_do for desktop actions and reflex_delegate_agent for coding or long writing tasks."
                        ]]
                    ],
                    "tools": [[
                        "functionDeclarations": [
                            [
                                "name": "reflex_cua_do",
                                "description": "Execute a bounded GUI goal on this desktop via cua-driver and gdp-wired.",
                                "parameters": [
                                    "type": "OBJECT",
                                    "properties": ["goal": ["type": "STRING"]],
                                    "required": ["goal"]
                                ]
                            ],
                            [
                                "name": "reflex_delegate_agent",
                                "description": "Hand off a coding, research, or writing task to the user's active Reflex agent.",
                                "parameters": [
                                    "type": "OBJECT",
                                    "properties": ["request": ["type": "STRING"]],
                                    "required": ["request"]
                                ]
                            ]
                        ]
                    ]]
                ]
            ]
        } else {
            payload = [
                "type": "session.update",
                "session": [
                    "modalities": ["audio", "text"],
                    "instructions": "You are Reflex Live on the user's computer. Keep replies concise. Call reflex_cua_do for desktop GUI actions and reflex_delegate_agent for coding or writing.",
                    "input_audio_format": "pcm16",
                    "output_audio_format": "pcm16",
                    "tools": [
                        [
                            "type": "function",
                            "name": "reflex_cua_do",
                            "description": "Execute a bounded GUI goal on this desktop via cua-driver and gdp-wired.",
                            "parameters": [
                                "type": "object",
                                "properties": ["goal": ["type": "string"]],
                                "required": ["goal"]
                            ]
                        ],
                        [
                            "type": "function",
                            "name": "reflex_delegate_agent",
                            "description": "Hand off a coding or writing task to the user's Reflex agent.",
                            "parameters": [
                                "type": "object",
                                "properties": ["request": ["type": "string"]],
                                "required": ["request"]
                            ]
                        ]
                    ]
                ]
            ]
        }
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let str = String(data: data, encoding: .utf8) {
            ws.send(.string(str)) { _ in }
        }
    }

    private func startLiveCallAudioCapture(ws: URLSessionWebSocketTask, provider: String) {
        let engine = AVAudioEngine()
        if settings.autoMicPassthrough && micPassthroughActive,
           let devID = Self.findAudioInputDevice(named: MicrophoneInstaller.name),
           let au = engine.inputNode.audioUnit {
            var mutableID = devID
            AudioUnitSetProperty(
                au,
                kAudioOutputUnitProperty_CurrentDevice,
                kAudioUnitScope_Global,
                0,
                &mutableID,
                UInt32(MemoryLayout<AudioDeviceID>.size)
            )
        }
        let targetRate: Double = provider == "gemini" ? 16_000 : 24_000
        let inputNode = engine.inputNode
        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard let pcmFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: targetRate,
            channels: 1,
            interleaved: true
        ), let converter = AVAudioConverter(from: hwFormat, to: pcmFormat) else { return }

        inputNode.installTap(onBus: 0, bufferSize: 2048, format: hwFormat) { [weak self, weak ws] buffer, _ in
            guard let ws else { return }
            let rms = Self.computeRMS(buffer)
            Task { @MainActor [weak self] in
                self?.pushLevel(rms)
                if rms > 0.03 { self?.resetLiveCallIdleTimer() }
            }
            // Local VAD gate: skip silent chunks so we don't burn live audio tokens on silence.
            guard rms > 0.015 else { return }
            let frameCap = AVAudioFrameCount(Double(buffer.frameLength) * targetRate / hwFormat.sampleRate) + 16
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: frameCap) else { return }
            var err: NSError?
            var consumed = false
            converter.convert(to: outBuf, error: &err) { _, outStatus in
                if consumed {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                consumed = true
                outStatus.pointee = .haveData
                return buffer
            }
            guard err == nil, outBuf.frameLength > 0, let ch = outBuf.int16ChannelData else { return }
            let byteCount = Int(outBuf.frameLength) * MemoryLayout<Int16>.size
            let b64 = Data(bytes: ch[0], count: byteCount).base64EncodedString()
            let frame: [String: Any]
            if provider == "gemini" {
                frame = [
                    "realtimeInput": [
                        "mediaChunks": [["mimeType": "audio/pcm;rate=16000", "data": b64]]
                    ]
                ]
            } else {
                frame = ["type": "input_audio_buffer.append", "audio": b64]
            }
            if let data = try? JSONSerialization.data(withJSONObject: frame),
               let str = String(data: data, encoding: .utf8) {
                ws.send(.string(str)) { _ in }
            }
        }
        do {
            engine.prepare()
            try engine.start()
            audioEngine = engine
        } catch {
            statusError = "Live Call audio capture failed: \(error.localizedDescription)"
            stopLiveCall()
        }
    }

    private func startLiveCallReceiveLoop(ws: URLSessionWebSocketTask, provider: String) {
        liveReceiveTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let message = try await ws.receive()
                    let text: String
                    switch message {
                    case .string(let s): text = s
                    case .data(let d): text = String(data: d, encoding: .utf8) ?? ""
                    @unknown default: continue
                    }
                    await self?.handleLiveCallMessage(text, ws: ws, provider: provider)
                } catch {
                    await MainActor.run { [weak self] in
                        guard let self, self.isLiveCallActive else { return }
                        self.statusError = "Live Call disconnected."
                        self.stopLiveCall()
                    }
                    break
                }
            }
        }
    }

    private func handleLiveCallMessage(_ raw: String, ws: URLSessionWebSocketTask, provider: String) async {
        guard let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return }

        if provider == "openai" {
            let type = obj["type"] as? String ?? ""
            if type == "response.audio.delta", let b64 = obj["delta"] as? String,
               let pcm = Data(base64Encoded: b64) {
                playPCM16(pcm, sampleRate: 24_000)
            } else if type == "response.function_call_arguments.done",
                      let name = obj["name"] as? String,
                      let callId = obj["call_id"] as? String,
                      let argsStr = obj["arguments"] as? String,
                      let argsData = argsStr.data(using: .utf8),
                      let args = try? JSONSerialization.jsonObject(with: argsData) as? [String: Any] {
                let output = await dispatchLiveTool(name: name, args: args)
                let reply: [String: Any] = [
                    "type": "conversation.item.create",
                    "item": [
                        "type": "function_call_output",
                        "call_id": callId,
                        "output": output
                    ]
                ]
                if let d = try? JSONSerialization.data(withJSONObject: reply),
                   let s = String(data: d, encoding: .utf8) {
                    ws.send(.string(s)) { _ in }
                    ws.send(.string("{\"type\":\"response.create\"}")) { _ in }
                }
            }
        } else {
            if let turn = (obj["serverContent"] as? [String: Any])?["modelTurn"] as? [String: Any],
               let parts = turn["parts"] as? [[String: Any]] {
                for p in parts {
                    if let inline = p["inlineData"] as? [String: Any],
                       let b64 = inline["data"] as? String,
                       let pcm = Data(base64Encoded: b64) {
                        playPCM16(pcm, sampleRate: 24_000)
                    }
                }
            }
            if let toolCall = obj["toolCall"] as? [String: Any],
               let calls = toolCall["functionCalls"] as? [[String: Any]] {
                var responses: [[String: Any]] = []
                for call in calls {
                    guard let name = call["name"] as? String,
                          let id = call["id"] as? String else { continue }
                    let args = call["args"] as? [String: Any] ?? [:]
                    let output = await dispatchLiveTool(name: name, args: args)
                    responses.append(["id": id, "name": name, "response": ["result": output]])
                }
                if !responses.isEmpty {
                    let reply: [String: Any] = ["toolResponse": ["functionResponses": responses]]
                    if let d = try? JSONSerialization.data(withJSONObject: reply),
                       let s = String(data: d, encoding: .utf8) {
                        ws.send(.string(s)) { _ in }
                    }
                }
            }
        }
    }

    private func dispatchLiveTool(name: String, args: [String: Any]) async -> String {
        if name == "reflex_cua_do", let goal = args["goal"] as? String {
            let req = Client.local.request("/api/cua/do", body: ["goal": goal], timeout: 120)
            if let (data, _) = try? await URLSession.shared.data(for: req),
               let text = String(data: data, encoding: .utf8) {
                return text
            }
            return "{\"ok\":false,\"error\":\"cua loop failed\"}"
        }
        if name == "reflex_delegate_agent", let text = args["request"] as? String {
            if let res = try? await Client.local.route(text, dry: false) {
                let decision = res.route?.decision ?? (res.ok ? "routed" : "failed")
                return "{\"ok\":\(res.ok),\"decision\":\"\(decision)\"}"
            }
            return "{\"ok\":false,\"error\":\"agent escalation failed\"}"
        }
        return "{\"ok\":false,\"error\":\"unknown tool\"}"
    }

    private func playPCM16(_ data: Data, sampleRate: Double) {
        if playbackEngine == nil {
            let engine = AVAudioEngine()
            let node = AVAudioPlayerNode()
            guard let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false) else { return }
            engine.attach(node)
            engine.connect(node, to: engine.mainMixerNode, format: fmt)
            try? engine.start()
            node.play()
            playbackEngine = engine
            playerNode = node
            playbackFormat = fmt
        }
        guard let node = playerNode, let fmt = playbackFormat else { return }
        let samples = data.count / MemoryLayout<Int16>.size
        guard samples > 0, let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(samples)),
              let dst = buf.floatChannelData?[0] else { return }
        buf.frameLength = AVAudioFrameCount(samples)
        data.withUnsafeBytes { raw in
            let src = raw.bindMemory(to: Int16.self)
            for i in 0..<samples {
                dst[i] = Float(src[i]) / 32768.0
            }
        }
        node.scheduleBuffer(buf)
    }

    // MARK: - Audio Helpers

    private func updateActiveInputLabel() {
        if settings.autoMicPassthrough && micPassthroughActive && reflexMicInstalled {
            activeInputName = "\(MicrophoneInstaller.name) · Phone Passthrough"
        } else {
            activeInputName = "Mac Default Microphone"
        }
    }

    private func pushLevel(_ rms: Double) {
        guard isListening || isLiveCallActive else { return }
        let now = Date()
        guard now.timeIntervalSince(lastLevelPushAt) >= 0.055 else { return }
        lastLevelPushAt = now
        let clamped = min(1.0, max(0.06, rms * 6.5))
        var next = barLevels
        if next.count == 12 {
            next.removeFirst()
            next.append(clamped)
            barLevels = next
        }
        // Self-heal wedged Apple Speech task: if user is clearly speaking for
        // >= 2.8s with zero transcript progress, flip to server fallback and
        // recreate SFSpeechRecognizer cleanly while ring-buffering live audio!
        if isListening && wedgeDetector.noteAudioRMS(rms, now: now.timeIntervalSinceReferenceDate) {
            _ = speechFencing.noteError(for: speechFencing.generation, wasOnDevice: true)
            _ = speechFencing.noteError(for: speechFencing.generation, wasOnDevice: true)
            speechRecognizer = nil
            scheduleRecognitionRestart(delayMs: 140)
        }
    }

    private nonisolated static func computeRMS(_ buffer: AVAudioPCMBuffer) -> Double {
        guard let data = buffer.floatChannelData?[0] else { return 0 }
        let count = Int(buffer.frameLength)
        guard count > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<count {
            let v = data[i]
            sum += v * v
        }
        return Double(sqrt(sum / Float(count)))
    }

    private static func deviceHasInputChannels(_ id: AudioDeviceID) -> Bool {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreamConfiguration,
            mScope: kAudioDevicePropertyScopeInput,
            mElement: kAudioObjectPropertyElementMain
        )
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(id, &addr, 0, nil, &size) == noErr, size > 0 else {
            return false
        }
        let raw = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { raw.deallocate() }
        guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, raw) == noErr else {
            return false
        }
        let list = UnsafeMutableAudioBufferListPointer(raw.assumingMemoryBound(to: AudioBufferList.self))
        return list.contains { $0.mNumberChannels > 0 }
    }

    private static func findAudioInputDevice(named target: String) -> AudioDeviceID? {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDevices,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr else {
            return nil
        }
        let count = Int(size) / MemoryLayout<AudioDeviceID>.size
        var ids = [AudioDeviceID](repeating: 0, count: count)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids) == noErr else {
            return nil
        }
        for id in ids {
            var nameAddr = AudioObjectPropertyAddress(
                mSelector: kAudioDevicePropertyDeviceNameCFString,
                mScope: kAudioObjectPropertyScopeGlobal,
                mElement: kAudioObjectPropertyElementMain
            )
            var cfName: Unmanaged<CFString>?
            var nameSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
            if AudioObjectGetPropertyData(id, &nameAddr, 0, nil, &nameSize, &cfName) == noErr,
               let name = cfName?.takeRetainedValue() as String?,
               name.localizedCaseInsensitiveContains(target) {
                return id
            }
        }
        return nil
    }
}
