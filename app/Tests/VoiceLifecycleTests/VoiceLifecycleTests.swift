import XCTest
@testable import ReflexShared

final class VoiceLifecycleTests: XCTestCase {
    func testStaleCancellationNeverTriggersCancelStorm() {
        var fence = SpeechRecognitionFencing()
        // Simulate 20 consecutive spoken utterances rotating recognition windows
        for _ in 0..<20 {
            let oldGen = fence.beginNextGeneration()
            fence.noteTranscriptionProgress()
            // Commit utterance -> immediately rotate to new generation
            let newGen = fence.beginNextGeneration()
            XCTAssertFalse(fence.isCurrent(oldGen))
            XCTAssertTrue(fence.isCurrent(newGen))

            // Apple Speech delivers delayed async Code=216 cancellation error for oldGen:
            // MUST return nil (completely ignored) and MUST NOT increment consecutiveErrors!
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

        // Successful transcription resets consecutive error count cleanly
        let gen4 = fence.beginNextGeneration()
        fence.noteTranscriptionProgress()
        XCTAssertEqual(fence.consecutiveErrors, 0)
        XCTAssertEqual(fence.noteError(for: gen4, wasOnDevice: false), 220)
    }
}
