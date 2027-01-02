import XCTest
@testable import ReflexShared

final class VoiceLifecycleTests: XCTestCase {
    func testStaleCancellationNeverTriggersCancelStorm() {
        var fence = SpeechRecognitionFencing()
        for _ in 0..<20 {
            let oldGen = fence.beginNextGeneration()
            fence.noteTranscriptionProgress()
            let newGen = fence.beginNextGeneration()
            XCTAssertFalse(fence.isCurrent(oldGen))
            XCTAssertTrue(fence.isCurrent(newGen))

            // Delayed async Code=216 cancellation error for oldGen MUST be ignored
            XCTAssertNil(fence.noteError(for: oldGen, wasOnDevice: true))
            XCTAssertEqual(fence.consecutiveErrors, 0)
            XCTAssertFalse(fence.forceServerFallback)
            XCTAssertTrue(fence.isCurrent(newGen))
        }
    }

    func testStopListeningInvalidatesAllInFlightTasks() {
        var fence = SpeechRecognitionFencing()
        let gen1 = fence.beginNextGeneration()
        let gen2 = fence.beginNextGeneration()
        fence.invalidateAll()
        XCTAssertFalse(fence.isCurrent(gen1))
        XCTAssertFalse(fence.isCurrent(gen2))
        XCTAssertNil(fence.noteError(for: gen1, wasOnDevice: true))
        XCTAssertNil(fence.noteError(for: gen2, wasOnDevice: true))
    }

    func testRepeatedOnDeviceErrorsBackoffAndTriggerServerFallback() {
        var fence = SpeechRecognitionFencing()
        let gen1 = fence.beginNextGeneration()
        XCTAssertEqual(fence.noteError(for: gen1, wasOnDevice: true), 220)
        XCTAssertFalse(fence.forceServerFallback)

        let gen2 = fence.beginNextGeneration()
        XCTAssertEqual(fence.noteError(for: gen2, wasOnDevice: true), 500)
        XCTAssertTrue(fence.forceServerFallback)

        let gen3 = fence.beginNextGeneration()
        XCTAssertEqual(fence.noteError(for: gen3, wasOnDevice: false), 1000)

        let gen4 = fence.beginNextGeneration()
        fence.noteTranscriptionProgress()
        XCTAssertEqual(fence.consecutiveErrors, 0)
        XCTAssertEqual(fence.noteError(for: gen4, wasOnDevice: false), 220)
    }

    func testContinuousDeltaSlicingAcrossBackToBackUtterancesWithoutRestart() {
        var tracker = SpeechDeltaTracker()
        tracker.reset(now: 100.0)

        // Utterance 1
        let t1 = "open mail"
        XCTAssertEqual(tracker.liveDelta(from: t1), "open mail")
        let shouldRotate1 = tracker.markCommitted(fullTranscript: t1, now: 102.0)
        XCTAssertFalse(shouldRotate1)

        // Apple Speech revises capitalization/punctuation on utterance 1 while user starts utterance 2
        let t2 = "Open Mail. Actually make it shorter"
        XCTAssertEqual(tracker.liveDelta(from: t2), "Actually make it shorter")
        let shouldRotate2 = tracker.markCommitted(fullTranscript: t2, now: 105.0)
        XCTAssertFalse(shouldRotate2)

        // Utterance 3 arrives immediately without killing recognizer
        let t3 = "Open Mail. Actually make it shorter, and include pricing"
        XCTAssertEqual(tracker.liveDelta(from: t3), "and include pricing")

        // Past 42 seconds -> requests graceful rotation
        let shouldRotate3 = tracker.markCommitted(fullTranscript: t3, now: 145.0)
        XCTAssertTrue(shouldRotate3)
    }

    func testActiveSpeechWedgeDetectorCatchesSilentRecognizer() {
        var detector = ActiveSpeechWedgeDetector(speechThreshold: 0.028, wedgeTimeoutSec: 2.5)
        detector.reset(now: 10.0)

        // Healthy speech with live transcript progress NEVER trips wedge detector
        XCTAssertFalse(detector.noteAudioRMS(0.08, now: 10.5))
        detector.noteTranscript("hello", now: 11.0)
        XCTAssertFalse(detector.noteAudioRMS(0.09, now: 12.0))
        detector.noteTranscript("hello reflex", now: 12.2)
        XCTAssertFalse(detector.noteAudioRMS(0.07, now: 13.5))

        // Now recognizer silently dies while user keeps speaking (RMS > 0.028, zero new text)
        XCTAssertFalse(detector.noteAudioRMS(0.09, now: 14.0))
        XCTAssertFalse(detector.noteAudioRMS(0.08, now: 15.5))
        XCTAssertTrue(detector.noteAudioRMS(0.09, now: 16.6))
    }
}
