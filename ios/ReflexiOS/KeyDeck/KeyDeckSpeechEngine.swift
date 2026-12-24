import AVFoundation
import Foundation
import ReflexShared
import Speech
import SwiftUI

// On-device Apple Speech Dictation Engine + Live Waveform Meter + Mac Mic Passthrough state
// (docs/mobile-nimvo-ux-spec.md Sections 3.5 & 4.3).

public struct DictationHistoryEntry: Identifiable, Codable, Equatable, Sendable {
    public var id = UUID()
    public var text: String
    public var language: String
    public var at: Date

    public init(id: UUID = UUID(), text: String, language: String, at: Date = Date()) {
        self.id = id
        self.text = text
        self.language = language
        self.at = at
    }
}

public enum MacMicPassthroughState: Equatable, Sendable {
    case off
    case asking(appName: String)
    case live
    case otherAppHint(appName: String)

    public var isLive: Bool {
        if case .live = self { return true }
        return false
    }
}

@MainActor
public final class KeyDeckSpeechEngine: ObservableObject {
    @Published public private(set) var isDictating = false
    @Published public var liveTranscript = ""
    @Published public var waveformLevels: [CGFloat] = [0.22, 0.54, 0.86, 0.42]
    @Published public var currentLanguageIndex = 0
    @Published public var languages: [(code: String, label: String)] = [
        ("en-US", "English"),
        ("es-ES", "Español"),
    ]
    @Published public private(set) var history: [DictationHistoryEntry] = []
    @Published public var speechError: String?
    private var generation = 0
    @Published public var macMicState: MacMicPassthroughState = .off
    @Published public var macMicAutoApprove = false
    @Published public var showDictationHistory = false

    private var sessionActive = false
    private var audioEngine: AVAudioEngine?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var demoTimer: Task<Void, Never>?
    public var isDemoMode: Bool = false

    public init(demoMode: Bool = false) {
        self.isDemoMode = demoMode
    }

    public var activeLanguageLabel: String {
        languages.indices.contains(currentLanguageIndex) ? languages[currentLanguageIndex].label : "English"
    }

    public var activeLocaleIdentifier: String {
        languages.indices.contains(currentLanguageIndex) ? languages[currentLanguageIndex].code : "en-US"
    }

    public func cycleLanguage() {
        guard !languages.isEmpty else { return }
        MeniscusHaptics.shared.keyTap()
        currentLanguageIndex = (currentLanguageIndex + 1) % languages.count
        if isDictating {
            let preserved = liveTranscript
            stopInternal(clearTranscript: false)
            startDictation(initialText: preserved)
        }
    }

    /// Dictation always takes priority over Mac Mic passthrough (Section 4.3).
    public func startDictation(initialText: String = "") {
        if macMicState.isLive {
            macMicState = .off
        }
        stopInternal(clearTranscript: true)
        let sessionID = generation
        MeniscusHaptics.shared.dictationStart()
        isDictating = true
        liveTranscript = initialText

        if isDemoMode {
            startDemoDictationStream(initialText: initialText)
            return
        }

        Task { @MainActor [weak self] in
            let permission = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
            }
            guard let self, self.generation == sessionID else { return }
            guard permission == .authorized, await AVAudioApplication.requestRecordPermission() else {
                if self.generation == sessionID { self.failSpeech("Allow microphone and speech recognition access in Settings.") }
                return
            }
            if self.generation == sessionID { self.beginLiveOnDeviceSpeech() }
        }
    }

    private func failSpeech(_ message: String = "Voice typing is unavailable. Check your microphone and language settings.") {
        let hasText = !liveTranscript.isEmpty
        stopInternal(clearTranscript: false)
        isDictating = hasText
        if !hasText { speechError = message }
    }

    public func cancelDictation() {
        MeniscusHaptics.shared.dictationCancel()
        let partial = liveTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
        if !partial.isEmpty {
            recordHistory(partial)
        }
        stopInternal(clearTranscript: true)
    }

    /// Finalizes dictation, records history, and returns committed text.
    @discardableResult
    public func commitDictation() -> String {
        MeniscusHaptics.shared.dictationCommit()
        let text = liveTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
            recordHistory(text)
        }
        stopInternal(clearTranscript: true)
        return text
    }

    public func toggleMacMic() {
        MeniscusHaptics.shared.modifierToggle()
        if macMicState.isLive {
            macMicState = .off
        } else {
            if isDictating { cancelDictation() }
            macMicState = .live
        }
    }

    public func triggerMacListeningPrompt(appName: String = "macOS") {
        if macMicAutoApprove {
            if isDictating { cancelDictation() }
            macMicState = .live
        } else {
            macMicState = .asking(appName: appName)
        }
    }

    public func approveMacMic(always: Bool) {
        if always { macMicAutoApprove = true }
        if isDictating { cancelDictation() }
        MeniscusHaptics.shared.dictationCommit()
        macMicState = .live
    }

    public func dismissMacMicBanner() {
        macMicState = .off
    }

    private func recordHistory(_ text: String) {
        history.removeAll { $0.text == text }
        history.insert(DictationHistoryEntry(text: text, language: activeLanguageLabel), at: 0)
        if history.count > 20 { history = Array(history.prefix(20)) }
    }

    private func stopInternal(clearTranscript: Bool) {
        generation += 1
        demoTimer?.cancel()
        demoTimer = nil
        recognitionTask?.cancel()
        recognitionTask = nil
        recognitionRequest?.endAudio()
        recognitionRequest = nil
        if let engine = audioEngine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            audioEngine = nil
        }
        if sessionActive {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            sessionActive = false
        }
        isDictating = false
        if clearTranscript { liveTranscript = "" }
    }

    private func beginLiveOnDeviceSpeech() {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: activeLocaleIdentifier)),
              recognizer.isAvailable else {
            failSpeech()
            return
        }
        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = true
        }

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker])
            try session.setActive(true)
            sessionActive = true
        } catch {
            failSpeech()
            return
        }

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            failSpeech()
            return
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self, weak request] buffer, _ in
            request?.append(buffer)
            guard let ch = buffer.floatChannelData?[0] else { return }
            let count = Int(buffer.frameLength)
            var sum: Float = 0
            for i in 0..<count { sum += ch[i] * ch[i] }
            let rms = min(1.0, sqrt(sum / Float(max(1, count))) * 7.5)
            Task { @MainActor [weak self] in
                guard let self, self.isDictating else { return }
                let level = CGFloat(max(0.16, rms))
                self.waveformLevels = [
                    max(0.18, level * 0.65),
                    max(0.24, level * 1.0),
                    max(0.20, level * 0.82),
                    max(0.16, level * 0.55),
                ]
            }
        }

        do {
            engine.prepare()
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            failSpeech()
            return
        }

        self.audioEngine = engine
        self.recognitionRequest = request
        let sessionID = generation
        self.recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor in
                guard let self, self.isDictating, self.generation == sessionID else { return }
                if let result {
                    self.liveTranscript = result.bestTranscription.formattedString
                }
                if error != nil || result?.isFinal == true {
                    self.failSpeech("No speech detected. Try again.")
                }
            }
        }
    }

    private func startDemoDictationStream(initialText: String) {
        demoTimer?.cancel()
        let phrase = initialText.isEmpty
            ? "Hey Claude, change the background in the home screen to Meniscus dark glass."
            : initialText
        let words = phrase.split(separator: " ").map(String.init)
        demoTimer = Task { [weak self] in
            guard let self else { return }
            var idx = initialText.isEmpty ? 0 : words.count
            if !initialText.isEmpty {
                self.liveTranscript = initialText
            }
            var phase = 0.0
            while !Task.isCancelled && self.isDictating {
                if idx < words.count {
                    idx += 1
                    self.liveTranscript = words.prefix(idx).joined(separator: " ")
                }
                phase += 0.55
                self.waveformLevels = [
                    0.28 + 0.55 * abs(CGFloat(sin(phase))),
                    0.35 + 0.60 * abs(CGFloat(cos(phase * 1.3))),
                    0.30 + 0.62 * abs(CGFloat(sin(phase * 0.9 + 1.1))),
                    0.24 + 0.48 * abs(CGFloat(cos(phase * 1.1 + 0.5))),
                ]
                try? await Task.sleep(for: .milliseconds(220))
            }
        }
    }
}
