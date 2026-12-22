import ReflexShared
import XCTest
@testable import Reflex

final class ReflexiOSTests: XCTestCase {

    // MARK: - KeyDeck Formal Modifier Transitions (frontend/src/keyboard/transitions.ts parity)

    func testModifierTapTransitions() {
        var mods = ModifierState()
        XCTAssertEqual(mods.mode(for: .command), .off)

        mods.tap(.command)
        XCTAssertEqual(mods.mode(for: .command), .oneShot)

        mods.tap(.command)
        XCTAssertEqual(mods.mode(for: .command), .locked)

        mods.tap(.command)
        XCTAssertEqual(mods.mode(for: .command), .off)
    }

    func testShiftTapAndHoldLock() {
        var mods = ModifierState()
        mods.tap(.shift)
        XCTAssertEqual(mods.mode(for: .shift), .oneShot)
        XCTAssertTrue(mods.isShifted)

        mods.tap(.shift)
        XCTAssertEqual(mods.mode(for: .shift), .off)

        mods.holdShift()
        XCTAssertEqual(mods.mode(for: .shift), .locked)

        mods.consumeOneShots()
        XCTAssertEqual(mods.mode(for: .shift), .locked, "Locked shift must survive consumeOneShots")
    }

    func testConsumeOneShotsPreservesLocked() {
        var mods = ModifierState()
        mods.tap(.control) // oneShot
        mods.tap(.option)  // oneShot
        mods.tap(.option)  // locked
        mods.tap(.capsLock) // locked

        mods.consumeOneShots()
        XCTAssertEqual(mods.mode(for: .control), .off)
        XCTAssertEqual(mods.mode(for: .option), .locked)
        XCTAssertEqual(mods.mode(for: .capsLock), .locked)
    }

    // MARK: - Terminal KeyDeck ANSI / Kitty Encoding

    func testTerminalEncoderControlAndKittySequences() {
        var ctrl = ModifierState()
        ctrl.tap(.control)
        XCTAssertEqual(TerminalKeyEncoder.encode(key: "c", mods: ctrl), "\u{03}")

        var shift = ModifierState()
        shift.tap(.shift)
        XCTAssertEqual(TerminalKeyEncoder.encode(key: "Enter", mods: shift, kittyProtocol: true), "\u{1B}[13;2u")
        XCTAssertEqual(TerminalKeyEncoder.encode(key: "Tab", mods: shift), "\u{1B}[Z")

        var fn = ModifierState()
        fn.tap(.function)
        XCTAssertEqual(TerminalKeyEncoder.encode(key: "ArrowUp", mods: fn), "\u{1B}[5~")
        XCTAssertEqual(TerminalKeyEncoder.encode(key: "ArrowLeft", mods: fn), "\u{1B}[H")
    }

    // MARK: - KeyDeck Layout Spec Geometry

    func testKeyDeckLayoutRowSpecs() {
        XCTAssertEqual(KeyDeckLayouts.compactPortraitPrimary.count, 5)
        XCTAssertEqual(KeyDeckLayouts.compactPortraitSymbols.count, 5)
        XCTAssertEqual(KeyDeckLayouts.fullClamshell.count, 6)
        XCTAssertEqual(KeyDeckLayouts.fullClamshell[0].keys.count, 13)
        XCTAssertEqual(KeyDeckLayouts.fullClamshell[0].heightFactor, 0.68, accuracy: 0.01)
    }

    // MARK: - iPhone Duo 5-Posture Classifier & 14pt Hinge Crease Dead-Zone

    func testDuoPostureClamshellAndCreaseDeadZone() {
        let size = CGSize(width: 780, height: 840)
        let division = CGRect(x: 0, y: 416, width: 780, height: 8) // physical 8pt crease -> must expand to >= 14pt dead-zone
        let geo = DuoPostureClassifier.classify(
            size: size,
            hingeAngle: 95,
            divisionRect: division,
            previous: .unfoldedFlat,
            override: nil
        )
        XCTAssertEqual(geo.posture, .clamshell)
        XCTAssertGreaterThanOrEqual(geo.hingeCreaseHeight, 14)
        XCTAssertTrue(geo.posture.usesFullSixRowKeyDeck)
        XCTAssertGreaterThan(geo.clamshellTopHeight, 120)
        XCTAssertGreaterThan(geo.clamshellBottomHeight, 180)
    }

    func testDuoPostureCoverAndUnfoldedClassification() {
        let cover = DuoPostureClassifier.classify(
            size: CGSize(width: 360, height: 740),
            hingeAngle: 0,
            divisionRect: .zero,
            previous: .regularPortrait,
            override: nil
        )
        XCTAssertEqual(cover.posture, .foldedCover)

        let flat = DuoPostureClassifier.classify(
            size: CGSize(width: 840, height: 760),
            hingeAngle: 180,
            divisionRect: .zero,
            previous: .clamshell,
            override: nil
        )
        XCTAssertEqual(flat.posture, .unfoldedFlat)
        XCTAssertTrue(flat.posture.showsThreeCapsuleHotbar)
        XCTAssertTrue(flat.posture.usesDualPaneWorkspace)
    }

    // MARK: - Pointer Acceleration S-Curve & QR Pairing Parser

    func testPointerAccelerationCurve() {
        let slow = RemotePointerCurve.scale(delta: CGSize(width: 10, height: 0), velocityPtsPerSec: 60)
        XCTAssertEqual(slow.width, 6.5, accuracy: 0.01)

        let fast = RemotePointerCurve.scale(delta: CGSize(width: 10, height: 0), velocityPtsPerSec: 800)
        XCTAssertEqual(fast.width, 24.0, accuracy: 0.01)
    }

    func testPairingQRParsing() {
        let parsed = ReflexCoreBridge.parsePairingQR("https://mac-studio.tail7c2a.ts.net/connect.html#0123456789abcdef0123456789abcdef.fedcba9876543210")
        XCTAssertEqual(parsed?.baseURL.absoluteString, "https://mac-studio.tail7c2a.ts.net")
        XCTAssertEqual(parsed?.code, "0123456789abcdef0123456789abcdef")
    }

    // MARK: - ReflexShared Cross-Platform Contracts & Markdown

    func testReflexSharedContractsAndMarkdown() {
        XCTAssertEqual(ProfileSpec.spec("claude", "tom"), "claude[tom]")
        XCTAssertEqual(ProfileSpec.split("claude[tom]").profile, "tom")
        XCTAssertEqual(PaneAddress.machine(of: "work/pane-1"), "work")
        XCTAssertTrue(TermTheme.tokyoNight.isDark)
        XCTAssertFalse(TermTheme.tokyoNightDay.isDark)

        let blocks = FeedMarkdown.parseBlocks("# Heading\n\n- item one\n- item two")
        XCTAssertEqual(blocks.count, 2)
    }
}
