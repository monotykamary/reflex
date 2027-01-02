import Foundation

/// Pure, unit-testable state machine governing `SFSpeechRecognitionTask`
/// generation fencing and exponential restart backoff. Prevents the classic
/// Apple Speech cancellation storm where an old cancelled task's async error
/// callback cancels the newly started task in an infinite loop.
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
