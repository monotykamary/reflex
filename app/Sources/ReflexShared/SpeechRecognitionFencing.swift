import Foundation

/// Pure, unit-testable state machine governing `SFSpeechRecognitionTask`
/// generation fencing, continuous multi-utterance delta slicing (so the
/// recognizer stays 100% HOT across consecutive sentences without cancel storms
/// or dropped syllables), exponential restart backoff, and active-audio wedge
/// detection ("waveform animates while zero text is transcribed").
public struct SpeechRecognitionFencing: Sendable, Equatable {
    public private(set) var generation: UInt64 = 0
    public private(set) var consecutiveErrors: Int = 0
    public private(set) var forceServerFallback: Bool = false

    public init() {}

    @discardableResult
    public mutating func beginNextGeneration() -> UInt64 {
        generation &+= 1
        return generation
    }

    public mutating func invalidateAll() {
        generation &+= 1
        consecutiveErrors = 0
    }

    public func isCurrent(_ gen: UInt64) -> Bool {
        gen == generation
    }

    public mutating func noteTranscriptionProgress() {
        consecutiveErrors = 0
    }

    /// Returns restart backoff in milliseconds if `gen` is the active task,
    /// or `nil` if the error belongs to an already-superseded task (MUST ignore).
    public mutating func noteError(for gen: UInt64, wasOnDevice: Bool) -> UInt64? {
        guard gen == generation else { return nil }
        consecutiveErrors += 1
        if wasOnDevice && consecutiveErrors >= 2 {
            forceServerFallback = true
        }
        switch consecutiveErrors {
        case 1: return 220
        case 2: return 500
        case 3: return 1000
        default: return 1800
        }
    }
}

/// Slices live spoken utterances off a single continuous `SFSpeechRecognitionTask`
/// cumulative transcript so Reflex NEVER has to kill/respawn Apple Speech after
/// every pause. Handles minor ASR punctuation/word revisions across the committed
/// boundary gracefully, and tells the caller when to perform a scheduled clean
/// window rotation (length >= 260 chars or elapsed >= 45s).
public struct SpeechDeltaTracker: Sendable, Equatable {
    public private(set) var committedPrefix: String = ""
    public private(set) var committedWordCount: Int = 0
    public private(set) var taskStartedAt: TimeInterval = 0

    public init() {}

    public mutating func reset(now: TimeInterval) {
        committedPrefix = ""
        committedWordCount = 0
        taskStartedAt = now
    }

    /// Extracts only the uncommitted live tail from Apple Speech's cumulative
    /// `bestTranscription.formattedString`.
    public func liveDelta(from fullTranscript: String) -> String {
        let trimmed = fullTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        if committedPrefix.isEmpty {
            return trimmed
        }
        // Fast path: exact case-insensitive prefix match
        if trimmed.count >= committedPrefix.count {
            let idx = trimmed.index(trimmed.startIndex, offsetBy: committedPrefix.count)
            if trimmed[..<idx].caseInsensitiveCompare(committedPrefix) == .orderedSame {
                return String(trimmed[idx...])
                    .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ",.;:-")))
            }
        }
        // Resilient path: Apple Speech occasionally revises punctuation or capitalization
        // in earlier words ("open mail" -> "Open Mail."). Slice by committed word count.
        let words = trimmed.split(whereSeparator: \.isWhitespace)
        if committedWordCount > 0 && words.count > committedWordCount {
            return words.dropFirst(committedWordCount).joined(separator: " ")
                .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ",.;:-")))
        }
        // If the recognizer reset its own buffer and started a fresh shorter string
        // completely different from committedPrefix, treat the whole string as new.
        if words.count <= committedWordCount {
            let normFull = Self.normalizeWords(trimmed)
            let normCommitted = Self.normalizeWords(committedPrefix)
            if !normCommitted.hasPrefix(normFull) && !normFull.hasPrefix(normCommitted) {
                return trimmed
            }
            return ""
        }
        return ""
    }

    /// Records that everything up through `fullTranscript` has been committed.
    /// Returns `true` if the recognition window should now rotate cleanly to
    /// stay well under Apple Speech's 60-second limit.
    @discardableResult
    public mutating func markCommitted(fullTranscript: String, now: TimeInterval) -> Bool {
        let trimmed = fullTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
        committedPrefix = trimmed
        committedWordCount = trimmed.split(whereSeparator: \.isWhitespace).count
        let elapsed = taskStartedAt > 0 ? (now - taskStartedAt) : 0
        return trimmed.count >= 240 || elapsed >= 42.0
    }

    private static func normalizeWords(_ s: String) -> String {
        s.lowercased()
            .split(whereSeparator: \.isWhitespace)
            .map { $0.trimmingCharacters(in: .punctuationCharacters) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
    }
}

/// Detects a wedged `SFSpeechRecognitionTask` where CoreAudio IS delivering
/// live speech-level RMS audio (`rms >= speechThreshold`), yet zero new
/// transcription characters arrive for `wedgeTimeoutSec`.
public struct ActiveSpeechWedgeDetector: Sendable, Equatable {
    public let speechThreshold: Double
    public let wedgeTimeoutSec: TimeInterval

    private var speechStartedAt: TimeInterval?
    private var lastTranscriptChangeAt: TimeInterval = 0
    private var lastObservedTranscript: String = ""

    public init(speechThreshold: Double = 0.028, wedgeTimeoutSec: TimeInterval = 2.8) {
        self.speechThreshold = speechThreshold
        self.wedgeTimeoutSec = wedgeTimeoutSec
    }

    public mutating func reset(now: TimeInterval) {
        speechStartedAt = nil
        lastTranscriptChangeAt = now
        lastObservedTranscript = ""
    }

    public mutating func noteTranscript(_ text: String, now: TimeInterval) {
        if text != lastObservedTranscript {
            lastObservedTranscript = text
            lastTranscriptChangeAt = now
            speechStartedAt = nil
        }
    }

    /// Feed live RMS audio level; returns `true` when sustained speech produced
    /// zero transcription output past `wedgeTimeoutSec` (trigger recognizer self-heal).
    public mutating func noteAudioRMS(_ rms: Double, now: TimeInterval) -> Bool {
        if rms >= speechThreshold {
            if speechStartedAt == nil {
                speechStartedAt = now
            }
            if let started = speechStartedAt,
               (now - started) >= wedgeTimeoutSec,
               (now - lastTranscriptChangeAt) >= wedgeTimeoutSec {
                speechStartedAt = nil
                lastTranscriptChangeAt = now
                return true
            }
        } else {
            // Brief inter-word dips (<0.5s) are normal; only reset if sustained quiet
            if let started = speechStartedAt, (now - started) < 0.25 {
                speechStartedAt = nil
            }
        }
        return false
    }
}
