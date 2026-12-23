import ReflexShared
import UIKit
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
        XCTAssertTrue(cover.posture.usesDuoEdgeRail)
        XCTAssertEqual(cover.resolvedVerticalBarEdge, .trailing)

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
        XCTAssertTrue(flat.posture.usesDuoEdgeRail)
        XCTAssertEqual(flat.resolvedVerticalBarEdge, .trailing)

        let regular = DuoPostureClassifier.classify(
            size: CGSize(width: 393, height: 852),
            hingeAngle: nil,
            divisionRect: .zero,
            previous: .regularPortrait,
            override: nil
        )
        XCTAssertEqual(regular.posture, .regularPortrait)
        XCTAssertFalse(regular.posture.usesDuoEdgeRail)
        XCTAssertFalse(DevicePosture.clamshell.usesDuoEdgeRail)

        let flippedGeo = PostureGeometry(
            posture: .foldedCover,
            containerSize: CGSize(width: 360, height: 740),
            hingeAngleDegrees: 0,
            verticalBarEdge: .leading
        )
        XCTAssertEqual(flippedGeo.resolvedVerticalBarEdge, .leading)

        // System appearance mode defaults to following iOS system theme (preferredColorScheme == nil)
        XCTAssertNil(AppAppearanceMode.system.preferredColorScheme)
        XCTAssertEqual(AppAppearanceMode.light.preferredColorScheme, .light)
        XCTAssertEqual(AppAppearanceMode.dark.preferredColorScheme, .dark)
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

    // MARK: - Live UniFFI Rust Core Verification (`core/reflex-client` via `ReflexClientFFI.xcframework`)

    func testLiveRustUniFFICoreBootAndTokens() {
        XCTAssertTrue(
            ReflexCoreBridge.isRustCoreAvailable,
            "ReflexClientFFI.xcframework must be linked so the live gdp-wired Rust UniFFI core is active"
        )

        let report = ReflexCoreBridge.bootstrap()
        XCTAssertTrue(report.isActive)
        XCTAssertTrue(report.passed, "Rust core boot self-test failed: \(report.diagnosticLine)")
        XCTAssertEqual(report.tokenVersion, "meniscus-nimvo-1")
        XCTAssertEqual(report.handles, ["VirtualKeyboard", "RemoteControl", "TerminalSession", "FeedInbox"])
        XCTAssertTrue(
            report.diagnosticLine.hasPrefix("ReflexRustCore: ACTIVE version="),
            "Unexpected diagnostic line: \(report.diagnosticLine)"
        )
        XCTAssertTrue(
            report.diagnosticLine.contains("tokens=meniscus-nimvo-1 handles=[VirtualKeyboard,RemoteControl,TerminalSession,FeedInbox] selfTest=PASS"),
            "Unexpected diagnostic line: \(report.diagnosticLine)"
        )

        // Verify real Rust meniscusDesignTokens() values hydrated into MeniscusMetrics
        let tokens = MeniscusMetrics.canonicalTokens
        XCTAssertTrue(tokens.sourceIsRust)
        XCTAssertEqual(tokens.version, "meniscus-nimvo-1")
        XCTAssertEqual(tokens.enterMs, 240)
        XCTAssertEqual(tokens.exitMs, 160)
        XCTAssertEqual(tokens.dragLockHoldMs, 350)
        XCTAssertEqual(tokens.postureResizeDebounceMs, 250)
        XCTAssertEqual(tokens.hingeCreasePt, 14.0, accuracy: 0.01)
        XCTAssertEqual(tokens.darkWorkingHex, "#5C8CFF")
        XCTAssertEqual(tokens.darkBlockedHex, "#FFB021")
        XCTAssertEqual(tokens.darkDoneHex, "#40D187")
        XCTAssertEqual(tokens.darkMicLiveHex, "#FF8A2B")
        XCTAssertEqual(tokens.darkKeyPressedGlowHex, "#3B82F6")
        XCTAssertEqual(tokens.builtInThemeNames.count, 4)

        // Transport factory must select the live UniFFI Rust backend
        let cfg = ReflexCoreConfig(baseURL: URL(string: "https://mac-studio.tailnet.ts.net")!, token: "test-token")
        let transport = ReflexCoreBridge.makeTransport(config: cfg)
        XCTAssertEqual(transport.backend, .uniffiRust)
    }

    func testLiveRustUniFFIKeyboardRemoteTerminalAndFeedHandles() {
        let runtime = ReflexCoreBridge.makeIsolatedRuntime()
        XCTAssertTrue(runtime.isActive)

        // 1. VirtualKeyboardHandle: layouts + gdp-wired KeyboardModifiers chord & one-shot clear
        XCTAssertEqual(runtime.keyboardLayoutRowCount(clamshell: false), 5)
        XCTAssertEqual(runtime.keyboardLayoutRowCount(clamshell: true), 6)

        XCTAssertEqual(runtime.tapModifier(.control), .oneShot)
        let ctrlC = runtime.encodeChar("c", kittyFlags: 0)
        XCTAssertEqual(ctrlC.vt100Sequence, "\u{03}")
        XCTAssertEqual(ctrlC.hidModifiers, 0x01)
        XCTAssertEqual(ctrlC.controlModeAfter, .off, "One-shot Control must clear after emitting chord")

        XCTAssertEqual(runtime.tapModifier(.shift), .oneShot)
        let shiftEnter = runtime.encodeEnter(kittyFlags: 1)
        XCTAssertEqual(shiftEnter.vt100Sequence, "\u{1B}[13;2u")
        XCTAssertEqual(shiftEnter.hidUsage, 0x28)
        XCTAssertEqual(shiftEnter.shiftModeAfter, .off)

        // 2. RemoteControlHandle: 5-posture transitions, 350ms drag-lock law, zoom + Fit
        let clamshell = runtime.setRemotePosture(.clamshell)
        XCTAssertEqual(clamshell.posture, .clamshell)

        let tooShortHold = runtime.longPressDragLock(holdMs: 200)
        XCTAssertFalse(tooShortHold.dragLocked, "gdp-wired drag_lock_requires_350ms law forbids <350ms drag lock")

        let engaged = runtime.longPressDragLock(holdMs: 350)
        XCTAssertTrue(engaged.dragLocked)

        let released = runtime.releaseDragLock()
        XCTAssertFalse(released.dragLocked)

        let direct = runtime.setRemotePointerMode(.directTouch)
        XCTAssertEqual(direct.pointerMode, .directTouch)

        let zoomed = runtime.pinchZoom(percent: 250)
        XCTAssertEqual(zoomed.zoomPct, 250)
        let fitted = runtime.fitZoom()
        XCTAssertEqual(fitted.zoomPct, 100)

        let unfolded = runtime.setRemotePosture(.unfoldedFlat)
        XCTAssertEqual(unfolded.posture, .unfoldedFlat)

        // 3. TerminalSessionHandle: live Rust vt100 parsing of ANSI bytes
        let termBytes = Data("\u{1B}[32mReflex\u{1B}[0m Rust Core\r\n$ ".utf8)
        let termSnap = runtime.feedOfflineTerminalBytes(termBytes, pane: "ios-unit-test", cols: 80, rows: 24)
        XCTAssertEqual(termSnap.pane, "ios-unit-test")
        XCTAssertEqual(termSnap.cols, 80)
        XCTAssertEqual(termSnap.rows, 24)
        XCTAssertTrue(
            termSnap.textLines.contains(where: { $0.contains("Reflex Rust Core") }),
            "Expected Rust vt100 grid to render 'Reflex Rust Core', got: \(termSnap.textLines.prefix(4))"
        )

        // 4. FeedInboxHandle: gdp-wired FeedThreadLaw unread -> markRead transition
        let feedCycle = runtime.evaluateFeedUnreadCycle(postId: "ios-unit-feed-1")
        XCTAssertEqual(feedCycle.before, 1)
        XCTAssertEqual(feedCycle.after, 0)
    }

    // MARK: - Zero Silent Demo Mode & Real Pairing Onboarding

    @MainActor
    func testUnpairedStoreDoesNotSilentlyEnterDemoMode() {
        let prevURL = UserDefaults.standard.string(forKey: "reflex.serverURL")
        let prevName = UserDefaults.standard.string(forKey: "reflex.serverName")
        defer {
            if let prevURL {
                UserDefaults.standard.set(prevURL, forKey: "reflex.serverURL")
            } else {
                UserDefaults.standard.removeObject(forKey: "reflex.serverURL")
            }
            if let prevName {
                UserDefaults.standard.set(prevName, forKey: "reflex.serverName")
            } else {
                UserDefaults.standard.removeObject(forKey: "reflex.serverName")
            }
        }

        UserDefaults.standard.removeObject(forKey: "reflex.serverURL")
        UserDefaults.standard.removeObject(forKey: "reflex.serverName")

        let realStore = ReflexMobileStore(demoMode: false)
        XCTAssertFalse(realStore.isDemoMode, "Unpaired users must never be dumped into silent fake demo mode")
        XCTAssertTrue(realStore.needsPairing, "Unpaired users must see Pair your Mac onboarding")
        XCTAssertTrue(realStore.state.agents.isEmpty)
        XCTAssertTrue(realStore.profiles.isEmpty)
        XCTAssertFalse(realStore.connected)

        // Calling connectConfiguredServer with no URL must stay unpaired, not load demo fixtures
        realStore.connectConfiguredServer()
        XCTAssertFalse(realStore.isDemoMode)
        XCTAssertTrue(realStore.needsPairing)

        // Explicit --demo mode still loads rich fixtures cleanly
        let demoStore = ReflexMobileStore(demoMode: true)
        XCTAssertTrue(demoStore.isDemoMode)
        XCTAssertFalse(demoStore.needsPairing)
        XCTAssertFalse(demoStore.state.agents.isEmpty)
        XCTAssertTrue(demoStore.state.agents.contains(where: { $0.parent != nil }), "Demo fixtures should exercise parent/child tree")
        XCTAssertTrue(demoStore.state.agents.contains(where: { $0.remote }), "Demo fixtures should exercise remote machine badges")
    }

    // MARK: - Harness Identity, Assets & Parent/Child Agent Tree Builder

    func testHarnessIdentityLogosAndAssets() {
        XCTAssertEqual(HarnessIdentity.assetName(for: "agy"), "logo-agy")
        XCTAssertEqual(HarnessIdentity.assetName(for: "amp"), "logo-amp")
        XCTAssertEqual(HarnessIdentity.assetName(for: "claude[tom]"), "logo-claude")
        XCTAssertEqual(HarnessIdentity.assetName(for: "codex[work] · reflex"), "logo-codex")
        XCTAssertEqual(HarnessIdentity.assetName(for: "opencode"), "logo-opencode")
        XCTAssertEqual(HarnessIdentity.assetName(for: "pi"), "logo-pi")
        XCTAssertEqual(HarnessIdentity.assetName(for: "pi-fabric"), "logo-pi")
        XCTAssertTrue(HarnessIdentity.isMonochrome("opencode"))
        XCTAssertFalse(HarnessIdentity.isMonochrome("claude"))

        // Verify bundled Asset Catalog PNGs load in the Reflex app test host
        for asset in ["logo-agy", "logo-amp", "logo-claude", "logo-codex", "logo-opencode", "logo-pi", "reflex-logo"] {
            XCTAssertNotNil(UIImage(named: asset), "Expected bundled image asset '\(asset)' in Assets.xcassets")
        }
    }

    func testAgentTreeBuilderHierarchyAndSorting() {
        let nodes = AgentTreeBuilder.build(from: DemoFixtures.agents)
        XCTAssertEqual(nodes.count, DemoFixtures.agents.count)
        // Blocked agent sorts first
        XCTAssertEqual(nodes.first?.agent.status, "blocked")

        // Child agents appear immediately under their parent with depth 1
        let parentIdx = nodes.firstIndex(where: { $0.agent.pane == "core:pane-ios-duo" })
        let child1Idx = nodes.firstIndex(where: { $0.agent.pane == "core:pane-ios-keydeck" })
        let child2Idx = nodes.firstIndex(where: { $0.agent.pane == "core:pane-ios-feed" })
        XCTAssertNotNil(parentIdx)
        XCTAssertNotNil(child1Idx)
        XCTAssertNotNil(child2Idx)
        if let p = parentIdx, let c1 = child1Idx, let c2 = child2Idx {
            XCTAssertEqual(nodes[p].depth, 0)
            XCTAssertEqual(nodes[c1].depth, 1)
            XCTAssertEqual(nodes[c2].depth, 1)
            XCTAssertTrue(c1 > p && c2 > p)
        }
    }

    func testPairingQRQueryAndKeyDeckSpacebarAudit() {
        let queryParsed = ReflexCoreBridge.parsePairingQR("https://mini.example.ts.net/?p=0123456789abcdef0123456789abcdef")
        XCTAssertEqual(queryParsed?.baseURL.absoluteString, "https://mini.example.ts.net")
        XCTAssertEqual(queryParsed?.code, "0123456789abcdef0123456789abcdef")

        // Spacebar must cleanly say "space" (never "U.S."), and no ugly "✳" badge in claudeTerminal
        let portraitSpace = KeyDeckLayouts.compactPortraitPrimary.last?.keys.first(where: { $0.id == "p-space" })
        XCTAssertEqual(portraitSpace?.role, .space(label: "space"))
        let symSpace = KeyDeckLayouts.compactPortraitSymbols.last?.keys.first(where: { $0.id == "s-space" })
        XCTAssertEqual(symSpace?.role, .space(label: "space"))
        XCTAssertFalse(FrontmostAppContext.claudeTerminal.badgeText.contains("✳"))
    }
}
