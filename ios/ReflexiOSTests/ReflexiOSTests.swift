import ReflexShared
import GameController
import LocalAuthentication
import UIKit
import UserNotifications
import XCTest
@testable import Reflex

final class ReflexiOSTests: XCTestCase {
    func testDoubleOptionRequiresTwoCleanReleases() {
        var keys = DoubleOptionGesture()
        func press(_ key: GCKeyCode, _ time: TimeInterval) {
            XCTAssertFalse(keys.update(key, pressed: true, at: time))
        }
        func release(_ key: GCKeyCode, _ time: TimeInterval, fires: Bool = false) {
            XCTAssertEqual(keys.update(key, pressed: false, at: time), fires)
        }
        press(.leftAlt, 0)
        press(.leftAlt, 0.02)
        release(.leftAlt, 0.06)
        press(.rightAlt, 0.1)
        release(.rightAlt, 0.2, fires: true)
        press(.leftAlt, 0.25)
        release(.leftAlt, 0.3)
        press(.leftAlt, 0.8)
        release(.leftAlt, 0.9)
        press(.leftAlt, 1)
        press(.keyK, 1.01)
        release(.keyK, 1.02)
        release(.leftAlt, 1.03)
        press(.rightAlt, 1.05)
        release(.rightAlt, 1.06)
        press(.leftShift, 1.07)
        press(.rightAlt, 1.08)
        release(.leftShift, 1.09)
        release(.rightAlt, 1.1)
        press(.leftAlt, 1.2)
        release(.leftAlt, 1.25)
    }

    func testSearchRequiresKeyboardAndWidePosture() {
        let landscape = PostureGeometry(posture: .unfoldedFlat, containerSize: CGSize(width: 1158, height: 756))
        let portrait = PostureGeometry(posture: .unfoldedFlat, containerSize: CGSize(width: 756, height: 1158))
        XCTAssertFalse(landscape.hidesAgentSearch(keyboard: false, isPad: true))
        XCTAssertTrue(landscape.hidesAgentSearch(keyboard: true, isPad: true))
        XCTAssertFalse(portrait.hidesAgentSearch(keyboard: true, isPad: true))
        XCTAssertTrue(portrait.hidesAgentSearch(keyboard: true, isPad: false))
        XCTAssertFalse(portrait.hidesAgentSearch(keyboard: false, isPad: false))
        for posture in [DevicePosture.foldedCover, .regularPortrait, .clamshell, .landscapeSlab] {
            let phone = PostureGeometry(posture: posture, containerSize: CGSize(width: 850, height: 390))
            XCTAssertFalse(phone.hidesAgentSearch(keyboard: true, isPad: false))
        }
    }

    func testComposerRequiresKeyboardAndAccessiblePalette() {
        for size in [CGSize(width: 756, height: 1158), CGSize(width: 1158, height: 756)] {
            let pad = PostureGeometry(posture: .regularPortrait, containerSize: size)
            XCTAssertTrue(pad.hidesAgentComposer(keyboard: true, isPad: true, paletteAvailable: true))
            XCTAssertFalse(pad.hidesAgentComposer(keyboard: false, isPad: true, paletteAvailable: true))
            XCTAssertFalse(pad.hidesAgentComposer(keyboard: true, isPad: true, paletteAvailable: false))
            XCTAssertFalse(pad.hidesAgentComposer(keyboard: true, isPad: false, paletteAvailable: true))
            let duo = PostureGeometry(posture: .unfoldedFlat, containerSize: size)
            XCTAssertTrue(duo.hidesAgentComposer(keyboard: true, isPad: false, paletteAvailable: true))
            XCTAssertFalse(duo.hidesAgentComposer(keyboard: true, isPad: false, paletteAvailable: false))
        }
    }

    func testPaletteRoute() throws {
        let url = try XCTUnwrap(PairedRoute.palette.url(base: "https://mac.example:8443", preferences: [:]))
        XCTAssertEqual(url.fragment, "palette")
        XCTAssertTrue(url.query?.contains("reflexHost=palette") == true)
    }

    @MainActor
    func testDesktopIndicatorsReturnWhenStreamCloses() {
        let scroll = UIScrollView()
        for mode in [DesktopPresentation.fullscreen, .inline, .closed] {
            mode.updateIndicators(on: scroll)
            XCTAssertEqual(scroll.showsVerticalScrollIndicator, mode == .closed)
            XCTAssertEqual(scroll.showsHorizontalScrollIndicator, mode == .closed)
            XCTAssertTrue(scroll.isScrollEnabled)
        }
    }

    func testStreamPreservesManualFullscreenChoiceUntilClosed() {
        var state = DesktopPresentation.closed
        state.toggleFullscreen()
        XCTAssertEqual(state, .closed)
        state.setStreaming(true)
        XCTAssertEqual(state, .fullscreen)
        state.toggleFullscreen()
        state.setStreaming(true)
        XCTAssertEqual(state, .inline)
        state.setStreaming(false)
        XCTAssertEqual(state, .closed)
        state.setStreaming(true)
        XCTAssertEqual(state, .fullscreen)
    }

    func testPairedWebRouteEscapesProfileAndDropsCredentials() throws {
        let base = "https://mac.example:8443/old?token=secret#old"
        let url = try XCTUnwrap(PairedRoute.new("codex[qa+test]").url(base: base, preferences: [:]))
        XCTAssertTrue(url.absoluteString.contains("qa%2Btest"))
        XCTAssertFalse(url.absoluteString.contains("secret"))
        XCTAssertTrue(url.absoluteString.contains("reflexHost=new"))
        XCTAssertEqual(PairedRoute.feed.url(base: base, preferences: [:])?.fragment, "feed")
        XCTAssertEqual(PairedRoute.desktops.url(base: base, preferences: [:])?.fragment, "desktops")
        XCTAssertNil(PairedRoute.feed.url(base: "https://user:secret@server", preferences: [:]))
    }

    func testAskRetainsProfileAndScopesRemoteTargets() throws {
        let json = #"{"type":"resume","cwd":"work:/tmp/demo","kind":"codex","profile":"qa","session":"abc","mode":"fork"}"#
        let action = try JSONDecoder().decode(AskRanking.Action.self, from: Data(json.utf8))
        let (path, payload) = try action.request(target: "work", prompt: "fix /tmp/pic.jpg", label: "test")
        XCTAssertEqual(path, "/api/resume")
        XCTAssertEqual(payload["cwd"], "work:/tmp/demo")
        XCTAssertEqual(payload["profile"], "qa")
        XCTAssertEqual(payload["mode"], "fork")
        XCTAssertEqual(payload["text"], "fix /tmp/pic.jpg")
        XCTAssertThrowsError(try action.request(target: ".", prompt: "fix", label: "test"))
        XCTAssertThrowsError(try action.request(target: "other", prompt: "fix", label: "test"))
        let spawn = AskRanking.Action(type: "spawn", cwd: "/tmp/demo", kind: "claude[work]")
        let (_, fields) = try spawn.request(target: "studio", prompt: "fix", label: "test")
        XCTAssertEqual(fields["cwd"], "studio:/tmp/demo")
        XCTAssertEqual(fields["profile"], "work")
        XCTAssertEqual(fields["kind"], "claude")
    }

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

    @MainActor
    func testSavedTerminalShortcutBytes() throws {
        let deck = KeyDeckState()
        let preset = try XCTUnwrap(KeyDeckShortcutPresets.terminal.first { $0.id == "term-shift-left" })
        let shortcut = CustomShortcut(label: "Queue", steps: preset.steps + [ShortcutStep(key: "Enter", code: "Enter")])
        let saved = try JSONEncoder().encode(shortcut)
        var events: [KeyDeckOutputEvent] = []
        deck.runShortcut(try JSONDecoder().decode(CustomShortcut.self, from: saved), mode: .terminal) { events.append($0) }
        XCTAssertEqual(events, [.terminalBytes("\u{1B}[1;2D"), .terminalBytes("\r")])
    }

    func testTerminalEncoderControlAndKittySequences() {
        var ctrl = ModifierState()
        ctrl.tap(.control)
        XCTAssertEqual(TerminalKeyEncoder.encode(key: "c", mods: ctrl), "\u{03}")

        var shift = ModifierState()
        shift.tap(.shift)
        XCTAssertEqual(TerminalKeyEncoder.encode(key: "ArrowLeft", mods: shift), "\u{1B}[1;2D")
        XCTAssertEqual(TerminalKeyEncoder.encode(key: "F19", mods: shift), "\u{1B}[33;2~")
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

        let utc = TimeZone(secondsFromGMT: 0)!
        let enUS = Locale(identifier: "en_US_POSIX")
        let sentMs = 1_798_734_060_000 // 2026-12-31T16:21:00Z
        let nowSameYear = sentMs + 120_000 // +2m
        let sameYearLabel = FeedTimestamp.postLabel(sentMs, nowMs: nowSameYear, locale: enUS, timeZone: utc)
        XCTAssertTrue(sameYearLabel.hasPrefix("2m · "), "Expected relative prefix, got: \(sameYearLabel)")
        XCTAssertTrue(sameYearLabel.contains("Dec") && sameYearLabel.contains("31") && sameYearLabel.contains("21"), "Expected date and minutes, got: \(sameYearLabel)")
        let nextYearNow = sentMs + 86_400_000 * 3
        let diffYearDate = FeedTimestamp.sentDateTime(sentMs, nowMs: nextYearNow, locale: enUS, timeZone: utc)
        XCTAssertTrue(diffYearDate.contains("2026"), "Expected year when crossing calendar years, got: \(diffYearDate)")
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
        var newest = DemoFixtures.agents[0]
        newest.parent = nil
        newest.createdAtMs = 200
        newest.status = "done"
        var older = DemoFixtures.agents[1]
        older.parent = nil
        older.createdAtMs = 100
        older.status = "blocked"
        XCTAssertEqual(AgentTreeBuilder.build(from: [older, newest]).first?.agent.pane, newest.pane)
        XCTAssertEqual(AgentTreeBuilder.build(from: DemoFixtures.agents.reversed()), nodes)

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

        // Real working top-strip presets (zero fake pinned app dock buttons)
        let termLabels = KeyDeckShortcutPresets.terminal.map(\.displayLabel)
        XCTAssertEqual(termLabels, ["Esc", "⇧←", "⇧Tab", "⌃C", "⌃D", "/clear", "git status"])
        let deskLabels = KeyDeckShortcutPresets.desktop.map(\.displayLabel)
        XCTAssertEqual(deskLabels, ["⌘Space", "⌘Tab", "⌘C", "⌘V", "⌘Z", "⌃↑"])
    }

    // MARK: - Bundled Terminal Font Cascade (`GeistMono` -> `JuliaMono` -> `Nerd-Symbols`)

    func testBundledTerminalFontsAndGlyphCascade() {
        ReflexTerminalFonts.registerBundledFontsIfNeeded()
        let loaded = ReflexTerminalFonts.loadedBundledPostScriptNames()
        XCTAssertTrue(
            loaded.contains(ReflexTerminalFonts.primaryPostScriptName),
            "Expected GeistMono-Regular in app bundle, loaded=\(loaded)"
        )
        XCTAssertTrue(
            loaded.contains(ReflexTerminalFonts.symbolsPostScriptName),
            "Expected JuliaMono-Regular in app bundle, loaded=\(loaded)"
        )
        XCTAssertTrue(
            loaded.contains(ReflexTerminalFonts.nerdPostScriptName),
            "Expected BlexMonoNFM in app bundle, loaded=\(loaded)"
        )

        let font = ReflexTerminalFonts.monoFont(size: 13)
        let requiredGlyphs: [UnicodeScalar] = [
            "⏺", "⏵", "⎿", "✻", "❯", "✓", "↳",
            "─", "│", "╭", "╮", "╰", "╯",
            UnicodeScalar(0xE0B0)!, // Nerd Powerline arrow
            UnicodeScalar(0xF015)!, // Nerd Font home icon
        ]
        for scalar in requiredGlyphs {
            XCTAssertTrue(
                ReflexTerminalFonts.hasGlyph(for: scalar, in: font),
                "Missing glyph (would render tofu ▯) for U+\(String(scalar.value, radix: 16, uppercase: true)) (\(scalar))"
            )
        }
    }

    // MARK: - Live Rust TerminalSessionHandle + OptimisticEchoEngine + TerminalOwnership

    func testLiveRustTerminalSessionEchoOwnershipAndUrls() throws {
        let session = RustLiveTerminalSession(pane: "pane-live-echo", cols: 80, rows: 24, isRemote: true)
        XCTAssertTrue(session.isRustBacked)

        // 1. Handshake stream v1 + state (Mac owns 120x36) + replay-start/end
        let s0 = try session.handleTextFrame("{\"type\":\"stream\",\"version\":1}", nowMs: 1000)
        XCTAssertTrue(s0.outboundJson.contains(where: { $0.contains("\"visibility\"") }))

        let s1 = try session.handleTextFrame(
            "{\"type\":\"state\",\"gen\":2,\"owner\":\"mac\",\"macOpen\":true,\"ptyCols\":120,\"ptyRows\":36}",
            nowMs: 1010
        )
        XCTAssertTrue(s1.ownership.macOpen)
        XCTAssertFalse(s1.ownership.owns)
        XCTAssertEqual(s1.ownership.ptyCols, 120)
        XCTAssertEqual(s1.ownership.ptyRows, 36)

        // Observing Mac: viewport resize MUST be blocked by proven TerminalOwnership law
        XCTAssertNil(session.requestResizeJson(cols: 60, rows: 20))
        // Explicit Fit to phone takeover MUST emit take json
        let takeJson = session.requestTakeoverJson(cols: 60, rows: 20)
        XCTAssertNotNil(takeJson)
        XCTAssertTrue(takeJson?.contains("\"take\"") == true)

        // Transition to phone ownership + feed prompt with Claude glyphs and URL
        _ = try session.handleTextFrame(
            "{\"type\":\"state\",\"gen\":3,\"owner\":\"phone\",\"macOpen\":true,\"ptyCols\":80,\"ptyRows\":24}",
            nowMs: 1020
        )
        let promptPayload = Data("⏺ Ready · https://reflex.build/docs\r\n❯ ".utf8)
        // Build v1 binary packet header: flags=0 (uncompressed), serial=1 LE, base=0 LE
        var pkt = Data([0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
        pkt.append(promptPayload)
        let afterPrompt = try session.handleBinaryFrame(pkt, nowMs: 1030)
        XCTAssertTrue(afterPrompt.outboundJson.contains(where: { $0.contains("\"applied\"") }))
        XCTAssertTrue(afterPrompt.urls.contains(where: { $0.url == "https://reflex.build/docs" }))

        // 2. Prepare user input -> Rust OptimisticEchoEngine produces exact cell-grid echoOverlay!
        let typed1 = session.prepareInput("h", nowMs: 1100)
        let typed2 = session.prepareInput("i", nowMs: 1110)
        XCTAssertTrue(typed1.outboundJson.first?.contains("\"input\"") == true)
        let overlay = try XCTUnwrap(typed2.echoOverlay, "Expected live cell-grid echoOverlay from Rust OptimisticEchoEngine")
        XCTAssertEqual(overlay.row, 1)
        XCTAssertEqual(overlay.col, 2)
        XCTAssertEqual(overlay.text, "hi")
        XCTAssertTrue(overlay.showCaret)
        XCTAssertGreaterThanOrEqual(overlay.clearCols, 3)

        // 3. Input-ack RTT sample + server echoes "hi" -> overlay reconciles cleanly to nil
        _ = try session.handleTextFrame("{\"type\":\"input-ack\",\"seq\":2}", nowMs: 1190)
        var echoPkt = Data([0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
        echoPkt.append(Data("hi".utf8))
        let reconciled = try session.handleBinaryFrame(echoPkt, nowMs: 1200)
        XCTAssertNil(reconciled.echoOverlay, "Overlay must clear once server confirms echoed bytes")

        // 4. Disabling optimistic echo suppresses predictions
        session.setOptimisticEchoEnabled(false)
        let disabledStep = session.prepareInput("z", nowMs: 1300)
        XCTAssertNil(disabledStep.echoOverlay)
    }

    // MARK: - All 8 Web Terminal Themes, Profiles Grouping & Missing Media Sanitizer

    func testEightWebTerminalThemesAndProfileLimitGrouping() {
        let names = ReflexTerminalThemes.allThemes.map(\.name)
        XCTAssertEqual(
            names,
            [
                "Tokyo Night",
                "Tokyo Night Storm",
                "Tokyo Night Day",
                "Catppuccin Mocha",
                "Catppuccin Latte",
                "Dracula",
                "Gruvbox Dark",
                "GitHub Light",
            ]
        )
        XCTAssertEqual(ReflexTerminalThemes.theme(named: "Auto", colorScheme: .dark).name, "Tokyo Night")
        XCTAssertEqual(ReflexTerminalThemes.theme(named: "Auto", colorScheme: .light).name, "Tokyo Night Day")
        XCTAssertEqual(ReflexTerminalThemes.theme(named: "Dracula", colorScheme: .dark).background, "#282a36")

        XCTAssertEqual(
            FeedMediaSanitizer.safeBasename("/Users/example/Projects/demo/si-jit-12.png"),
            "si-jit-12.png"
        )
    }

    // MARK: - Meniscus × Nimvo 1.14: Paired Keyup, Lock Truthfulness, Posture Bridge, Notifications & Widget Snapshot

    @MainActor
    func testTriggerMissionControlSendsPairedKeydownAndKeyup() {
        let state = RemoteDesktopState(desktop: DemoFixtures.desktops[0], isDemoMode: false)
        var evaluated: [String] = []
        state.jsEvaluator = { evaluated.append($0) }

        state.triggerMissionControl()

        XCTAssertEqual(evaluated.count, 2, "Mission Control must emit paired keydown and keyup")
        XCTAssertTrue(evaluated[0].contains("'keydown'") && evaluated[0].contains("'ArrowUp'") && evaluated[0].contains("ctrl:true"))
        XCTAssertTrue(evaluated[1].contains("'keyup'") && evaluated[1].contains("'ArrowUp'") && evaluated[1].contains("ctrl:true"))
    }

    @MainActor
    func testBiometricUnlockTruthfulnessInLiveAndDemoModes() async {
        struct StubBiometrics: BiometricAuthEvaluating {
            let canEval: Bool
            let evalSuccess: Bool
            func canEvaluatePolicy(_ policy: LAPolicy, error: NSErrorPointer) -> Bool {
                if !canEval, let error {
                    error.pointee = NSError(domain: "LAError", code: -6, userInfo: [NSLocalizedDescriptionKey: "Biometry not enrolled"])
                }
                return canEval
            }
            func evaluatePolicy(_ policy: LAPolicy, localizedReason: String, reply: @escaping (Bool, Error?) -> Void) {
                reply(evalSuccess, evalSuccess ? nil : NSError(domain: "LAError", code: -2, userInfo: [NSLocalizedDescriptionKey: "Canceled"]))
            }
        }

        // 1. Live mode + unavailable biometrics MUST NOT silently clear macScreenLocked
        let liveUnavailable = RemoteDesktopState(desktop: DemoFixtures.desktops[0], isDemoMode: false)
        liveUnavailable.macScreenLocked = true
        liveUnavailable.biometricEvaluator = StubBiometrics(canEval: false, evalSuccess: false)
        let unavailableOutcome = await withCheckedContinuation { cont in
            liveUnavailable.authenticateBiometricUnlockResult { cont.resume(returning: $0) }
        }
        if case .unavailable = unavailableOutcome {} else {
            XCTFail("Expected .unavailable in live mode, got \(unavailableOutcome)")
        }
        XCTAssertTrue(liveUnavailable.macScreenLocked, "Live mode must NEVER silently unlock when biometrics fail")
        XCTAssertNotNil(liveUnavailable.biometricUnlockError)
        liveUnavailable.beginPasswordUnlock()
        XCTAssertTrue(liveUnavailable.showKeyboard || liveUnavailable.hardwareKeyboardAttached)

        // 2. Live mode + biometric success without a custom host unlock hook validates local intent
        //    and opens password focus without calling any nonexistent JS API or spinning forever
        let livePassword = RemoteDesktopState(desktop: DemoFixtures.desktops[0], isDemoMode: false)
        livePassword.macScreenLocked = true
        livePassword.biometricEvaluator = StubBiometrics(canEval: true, evalSuccess: true)
        var evaluatedScripts: [String] = []
        livePassword.jsEvaluator = { evaluatedScripts.append($0) }
        let passwordOutcome = await withCheckedContinuation { cont in
            livePassword.authenticateBiometricUnlockResult { cont.resume(returning: $0) }
        }
        XCTAssertEqual(passwordOutcome, .requiresPasswordEntry)
        XCTAssertTrue(evaluatedScripts.isEmpty, "Live unlock must never call nonexistent requestBiometricUnlock JS")
        XCTAssertTrue(livePassword.macScreenLocked, "Live mode must keep macScreenLocked true until real host locked==false arrives")
        XCTAssertFalse(livePassword.unlockAwaitingHostConfirmation, "Live mode must not spin forever awaiting nonexistent unlock callback")
        XCTAssertTrue(livePassword.showKeyboard || livePassword.hardwareKeyboardAttached)

        // 2b. Live mode + explicit host unlock hook waits cleanly until host confirms unlock
        let liveAwaiting = RemoteDesktopState(desktop: DemoFixtures.desktops[0], isDemoMode: false)
        liveAwaiting.macScreenLocked = true
        liveAwaiting.biometricEvaluator = StubBiometrics(canEval: true, evalSuccess: true)
        var requestedHostUnlock = false
        liveAwaiting.onHostUnlockRequest = { requestedHostUnlock = true }
        let awaitingOutcome = await withCheckedContinuation { cont in
            liveAwaiting.authenticateBiometricUnlockResult { cont.resume(returning: $0) }
        }
        XCTAssertEqual(awaitingOutcome, .awaitingHostConfirmation)
        XCTAssertTrue(requestedHostUnlock)
        XCTAssertTrue(liveAwaiting.macScreenLocked, "Live mode must keep macScreenLocked true until host confirms unlock")
        XCTAssertTrue(liveAwaiting.unlockAwaitingHostConfirmation)

        // Host confirmation clears lock cleanly
        liveAwaiting.confirmHostUnlock()
        XCTAssertFalse(liveAwaiting.macScreenLocked)
        XCTAssertFalse(liveAwaiting.unlockAwaitingHostConfirmation)

        // 3. Explicit demo mode allows local fallback when biometrics unavailable
        let demoState = RemoteDesktopState(desktop: DemoFixtures.desktops[0], isDemoMode: true)
        demoState.macScreenLocked = true
        demoState.biometricEvaluator = StubBiometrics(canEval: false, evalSuccess: false)
        let demoOutcome = await withCheckedContinuation { cont in
            demoState.authenticateBiometricUnlockResult { cont.resume(returning: $0) }
        }
        XCTAssertEqual(demoOutcome, .unlockedDemo)
        XCTAssertFalse(demoState.macScreenLocked)
    }

    func testNativePostureBridgeSingleDeliveryPath() {
        let folding = NativePostureBridgePayload(
            posture: .clamshell,
            aspect: 1.9234,
            hingeAngle: 95.0,
            transition: "folding"
        ).javascript()
        XCTAssertTrue(folding.contains("if(typeof window.__reflexNativePosture==='function')window.__reflexNativePosture(d);else window.dispatchEvent(new CustomEvent('reflex:native-posture',{detail:d}));"))
        XCTAssertFalse(folding.contains("window.__reflexNativePosture?.(d);window.dispatchEvent"), "Must never deliver posture twice")
        XCTAssertFalse(folding.contains("window.__reflexNativePosture=d") || folding.contains("window.__reflexNativePosture = d"), "Must invoke bridge function, never overwrite it")
        XCTAssertTrue(folding.contains("posture:\"clamshell\""))
        XCTAssertTrue(folding.contains("hingeAngle:95.00"))
        XCTAssertTrue(folding.contains("transition:\"folding\""))

        let settled = NativePostureBridgePayload(
            posture: .unfoldedFlat,
            aspect: 1.5,
            hingeAngle: nil,
            transition: "settled"
        ).javascript()
        XCTAssertTrue(settled.contains("posture:\"landscape\""), "unfoldedFlat must normalize to 'landscape' for voxl PostureName contract")
        XCTAssertTrue(settled.contains("hingeAngle:null"))
        XCTAssertTrue(settled.contains("transition:\"settled\""))
    }

    func testBinaryNotificationEligibilityZeroSubstringGuessing() throws {
        // 1. Both categories are registered
        let approvalCategory = ReflexApprovalActionHandler.makeApprovalCategory()
        XCTAssertEqual(approvalCategory.identifier, "REFLEX_APPROVAL")
        XCTAssertEqual(approvalCategory.actions.map(\.identifier), ["SHOW_ME", "DENY", "APPROVE"])
        XCTAssertEqual(approvalCategory.actions[0].options, [.foreground])
        XCTAssertEqual(approvalCategory.actions[1].options, [.destructive, .authenticationRequired])
        XCTAssertEqual(approvalCategory.actions[2].options, [.authenticationRequired])

        let showMeCategory = ReflexApprovalActionHandler.makeShowMeOnlyCategory()
        XCTAssertEqual(showMeCategory.identifier, "REFLEX_APPROVAL_SHOW_ME")
        XCTAssertEqual(showMeCategory.actions.map(\.identifier), ["SHOW_ME"])

        // 2. Daemon-supplied approveKey + denyKey + approvalNonce enables Approve/Deny
        let authorized = ItemInfo(
            id: 42,
            kind: "ask",
            pane: "studio/pane-9",
            agent: "Claude",
            title: "Run tests?",
            body: "Allow running swift test?",
            options: [
                OptionInfo(key: "1", label: "Allow once", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "1")),
                OptionInfo(key: "2", label: "Deny", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "2")),
            ],
            at: 100_000,
            approvalNonce: "nonce-abc-123",
            approveKey: "1",
            denyKey: "2",
            expiresAtMs: 200_000
        )
        let authorizedPayload = try XCTUnwrap(ReflexApprovalNotificationPayload.from(item: authorized, originURLString: "https://mac-a.ts.net"))
        XCTAssertTrue(authorizedPayload.supportsBinaryActions)
        XCTAssertEqual(authorizedPayload.categoryIdentifier, ReflexNotificationIdentifiers.approvalCategory)
        XCTAssertEqual(authorizedPayload.approveKey, "1")
        XCTAssertEqual(authorizedPayload.denyKey, "2")
        XCTAssertEqual(authorizedPayload.approvalNonce, "nonce-abc-123")
        XCTAssertEqual(authorizedPayload.expiresAtMs, 200_000)

        // 3. Missing daemon keys -> Show Me ONLY even if labels literally say "Approve" / "Deny"
        let missingKeys = ItemInfo(
            id: 43,
            kind: "ask",
            pane: "studio/pane-9",
            agent: "Claude",
            title: "Allow command?",
            body: "Yes / No",
            options: [
                OptionInfo(key: "1", label: "Approve", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "1")),
                OptionInfo(key: "2", label: "Deny", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "2")),
            ],
            at: 100_000
        )
        let missingKeysPayload = try XCTUnwrap(ReflexApprovalNotificationPayload.from(item: missingKeys, originURLString: "https://mac-a.ts.net"))
        XCTAssertFalse(missingKeysPayload.supportsBinaryActions, "Must NEVER guess Approve/Deny from substrings")
        XCTAssertEqual(missingKeysPayload.categoryIdentifier, ReflexNotificationIdentifiers.showMeOnlyCategory)
        XCTAssertNil(missingKeysPayload.approveKey)
        XCTAssertNil(missingKeysPayload.denyKey)

        // 4. Reversed / localized / single-option / persistent-grant menus without daemon keys -> Show Me ONLY
        let localized = ItemInfo(
            id: 44,
            kind: "ask",
            pane: "studio/pane-9",
            agent: "Claude",
            title: "Autoriser ?",
            body: "Choix",
            options: [
                OptionInfo(key: "a", label: "Refuser", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "a")),
                OptionInfo(key: "b", label: "Toujours autoriser", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "b")),
            ],
            at: 100_000
        )
        let localizedPayload = try XCTUnwrap(ReflexApprovalNotificationPayload.from(item: localized))
        XCTAssertFalse(localizedPayload.supportsBinaryActions)
        XCTAssertEqual(localizedPayload.categoryIdentifier, ReflexNotificationIdentifiers.showMeOnlyCategory)

        let singleOption = ItemInfo(
            id: 45,
            kind: "ask",
            pane: "studio/pane-9",
            agent: "Codex",
            title: "Queued question",
            body: "Press shift-left",
            options: [
                OptionInfo(key: "1", label: "Yes, allow always", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "1")),
            ],
            at: 100_000,
            approvalNonce: "nonce-single",
            approveKey: "1",
            denyKey: "1"
        )
        let singlePayload = try XCTUnwrap(ReflexApprovalNotificationPayload.from(item: singleOption))
        XCTAssertFalse(singlePayload.supportsBinaryActions, "Identical approveKey/denyKey must not enable binary actions")
        XCTAssertEqual(singlePayload.categoryIdentifier, ReflexNotificationIdentifiers.showMeOnlyCategory)

        // 5. Missing nonce even with approveKey/denyKey -> Show Me ONLY
        let missingNonce = ItemInfo(
            id: 46,
            kind: "ask",
            pane: "studio/pane-9",
            agent: "Claude",
            title: "Persistent grant?",
            body: "Allow for session?",
            options: [
                OptionInfo(key: "1", label: "Allow once", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "1")),
                OptionInfo(key: "2", label: "Deny", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "2")),
            ],
            at: 100_000,
            approvalNonce: nil,
            approveKey: "1",
            denyKey: "2"
        )
        let missingNoncePayload = try XCTUnwrap(ReflexApprovalNotificationPayload.from(item: missingNonce))
        XCTAssertFalse(missingNoncePayload.supportsBinaryActions)
        XCTAssertEqual(missingNoncePayload.categoryIdentifier, ReflexNotificationIdentifiers.showMeOnlyCategory)

        // 6. Equal-length text mutations produce distinct revisions (not length-only hash)
        var edited = authorized
        edited.body = "Allow running cargo test?"
        XCTAssertEqual(authorized.body.count, edited.body.count)
        let editedPayload = try XCTUnwrap(ReflexApprovalNotificationPayload.from(item: edited, originURLString: "https://mac-a.ts.net"))
        XCTAssertNotEqual(authorizedPayload.revision, editedPayload.revision)
    }

    func testNotificationActionsDismissQueuedCuaDenyAndOriginMismatch() async throws {
        final class MockDispatcher: ReflexApprovalDaemonDispatching, @unchecked Sendable {
            var answerResult = AnswerActionResult(ok: true, dispatchId: 77, queued: true, statusCode: 200, error: nil)
            var controlResult = DesktopControlActionResult(ok: true, statusCode: 200, error: nil)
            var lastAnswer: (item: Int, pane: String, key: String, nonce: String?, intent: String, source: String, authenticated: Bool, expiresAtMs: Int?)?
            var lastControl: (machine: String, requestId: String, action: String, source: String, authenticated: Bool, expiresAtMs: Int?)?

            func answerInbox(item: Int, pane: String, key: String, approvalNonce: String?, intent: String, source: String, authenticated: Bool, expiresAtMs: Int?) async -> AnswerActionResult {
                lastAnswer = (item, pane, key, approvalNonce, intent, source, authenticated, expiresAtMs)
                return answerResult
            }

            func controlDesktop(machine: String, requestId: String, action: String, source: String, authenticated: Bool, expiresAtMs: Int?) async -> DesktopControlActionResult {
                lastControl = (machine, requestId, action, source, authenticated, expiresAtMs)
                return controlResult
            }
        }

        let originA = "https://mac-a.ts.net:8443"
        let originB = "https://mac-b.ts.net:8443"
        let scopeA = ReflexOriginScope.scope(for: originA)
        let scopeB = ReflexOriginScope.scope(for: originB)
        XCTAssertNotEqual(scopeA, scopeB)

        let item = ItemInfo(
            id: 42,
            kind: "ask",
            pane: "studio/pane-9",
            agent: "Claude",
            title: "Run tests?",
            body: "Allow running swift test?",
            options: [
                OptionInfo(key: "1", label: "Approve", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "1")),
                OptionInfo(key: "2", label: "Deny", action: ActionInfo(type: "press", pane: "studio/pane-9", key: "2")),
            ],
            at: 100_000,
            approvalNonce: "nonce-42",
            approveKey: "1",
            denyKey: "2"
        )
        let payloadA = try XCTUnwrap(ReflexApprovalNotificationPayload.from(item: item, originURLString: originA))
        let payloadB = try XCTUnwrap(ReflexApprovalNotificationPayload.from(item: item, originURLString: originB))
        XCTAssertNotEqual(payloadA.notificationIdentifier, payloadB.notificationIdentifier)
        XCTAssertNotEqual(payloadA.deduplicationKey, payloadB.deduplicationKey)
        XCTAssertNil(payloadA.expiresAtMs)

        // 1. Dismissal action is ignored cleanly (never falls through to failure)
        let dismissed = await ReflexApprovalActionHandler.execute(
            actionIdentifier: UNNotificationDismissActionIdentifier,
            payload: payloadA,
            dispatcher: nil
        )
        XCTAssertEqual(dismissed, .dismissed)

        // 2. SHOW_ME routes deep link
        let showRes = await ReflexApprovalActionHandler.execute(
            actionIdentifier: ReflexNotificationIdentifiers.actionShowMe,
            payload: payloadA,
            dispatcher: nil
        )
        XCTAssertEqual(showRes, .openedDeepLink(.approval(id: "42", pane: "studio/pane-9", machine: "studio", mode: "show")))

        // 3. /api/answer acceptance reports .queued (NEVER claiming already executed) with full auth fields
        let dispatcher = MockDispatcher()
        let queuedApprove = await ReflexApprovalActionHandler.execute(
            actionIdentifier: ReflexNotificationIdentifiers.actionApprove,
            payload: payloadA,
            dispatcher: dispatcher,
            currentOriginScope: scopeA,
            nowMs: 100_000 + 2 * 60 * 60 * 1000
        )
        XCTAssertEqual(queuedApprove, .queued(action: "APPROVE", requestId: "42", dispatchId: 77))
        XCTAssertEqual(dispatcher.lastAnswer?.item, 42)
        XCTAssertEqual(dispatcher.lastAnswer?.key, "1")
        XCTAssertEqual(dispatcher.lastAnswer?.nonce, "nonce-42")
        XCTAssertEqual(dispatcher.lastAnswer?.pane, "studio/pane-9")
        XCTAssertEqual(dispatcher.lastAnswer?.intent, "approve")
        XCTAssertEqual(dispatcher.lastAnswer?.source, "notification")
        XCTAssertEqual(dispatcher.lastAnswer?.authenticated, true)

        // 4. Origin mismatch is rejected before dispatch
        dispatcher.lastAnswer = nil
        let wrongOrigin = await ReflexApprovalActionHandler.execute(
            actionIdentifier: ReflexNotificationIdentifiers.actionApprove,
            payload: payloadA,
            dispatcher: dispatcher,
            currentOriginScope: scopeB
        )
        if case .failed = wrongOrigin {} else { XCTFail("Expected .failed on origin mismatch, got \(wrongOrigin)") }
        XCTAssertNil(dispatcher.lastAnswer)

        // 5. Explicit server-provided expiresAtMs in the past IS rejected before dispatch
        let expiredPayload = try XCTUnwrap(ReflexApprovalNotificationPayload.from(item: item, originURLString: originA, expiresAtMs: 105_000))
        let expiredRes = await ReflexApprovalActionHandler.execute(
            actionIdentifier: ReflexNotificationIdentifiers.actionApprove,
            payload: expiredPayload,
            dispatcher: dispatcher,
            currentOriginScope: scopeA,
            nowMs: 200_000
        )
        XCTAssertEqual(expiredRes, .expired(requestId: "42"))
        XCTAssertNil(dispatcher.lastAnswer)

        // 6. CUA lock-screen denial ALWAYS sends pending-only "deny" (NEVER "stop") with auth fields
        let pendingDesktop = DesktopInfo(
            cua: ComputerUse(id: "cua-req-9", controller: "Claude", existingProfile: false, observe: false, state: "pending", tool: "click", busy: false),
            id: "this-mac",
            name: "Mac Studio",
            local: true,
            online: true,
            host: "mac-a.ts.net",
            os: "macos",
            model: "Mac Studio",
            phase: "running",
            viewers: 1
        )
        let cuaPayload = try XCTUnwrap(ReflexApprovalNotificationPayload.from(desktop: pendingDesktop, originURLString: originA))
        XCTAssertEqual(cuaPayload.denyKey, "deny")
        let cuaDenyRes = await ReflexApprovalActionHandler.execute(
            actionIdentifier: ReflexNotificationIdentifiers.actionDeny,
            payload: cuaPayload,
            dispatcher: dispatcher,
            currentOriginScope: scopeA
        )
        XCTAssertEqual(cuaDenyRes, .confirmed(action: "DENY", requestId: "cua-req-9"))
        XCTAssertEqual(dispatcher.lastControl?.action, "deny", "CUA lock-screen denial MUST send pending-only 'deny', never 'stop'")
        XCTAssertEqual(dispatcher.lastControl?.requestId, "cua-req-9")
        XCTAssertEqual(dispatcher.lastControl?.source, "notification")
        XCTAssertEqual(dispatcher.lastControl?.authenticated, true)

        // 7. HTTP 409 / 423 failure surfaces honest error text
        dispatcher.answerResult = AnswerActionResult(ok: false, dispatchId: nil, queued: false, statusCode: 409, error: "Approval request already resolved (409).")
        let failedDeny = await ReflexApprovalActionHandler.execute(
            actionIdentifier: ReflexNotificationIdentifiers.actionDeny,
            payload: payloadA,
            dispatcher: dispatcher,
            currentOriginScope: scopeA
        )
        XCTAssertEqual(failedDeny, .failed(action: "DENY", reason: "Approval request already resolved (409)."))
    }

    @MainActor
    func testNotificationManagerOriginInvalidationFocusOrderRetryAndColdStart() async throws {
        final class FakeNotificationCenter: NotificationDeliveryCenter {
            var addedRequests: [UNNotificationRequest] = []
            var removedDelivered: [[String]] = []
            var removedPending: [[String]] = []
            var deliveredSeed: [DeliveredNotificationRecord] = []
            var pendingSeed: [DeliveredNotificationRecord] = []
            var failNextAdd = false

            func setCategories(_ categories: Set<UNNotificationCategory>) {}
            func add(_ request: UNNotificationRequest, completion: @escaping @Sendable (Error?) -> Void) {
                addedRequests.append(request)
                if failNextAdd {
                    failNextAdd = false
                    completion(NSError(domain: "UNError", code: 1, userInfo: [NSLocalizedDescriptionKey: "Temp add failure"]))
                } else {
                    completion(nil)
                }
            }
            func removeDelivered(withIdentifiers identifiers: [String]) { removedDelivered.append(identifiers) }
            func removePending(withIdentifiers identifiers: [String]) { removedPending.append(identifiers) }
            func fetchDelivered(completion: @escaping @Sendable ([DeliveredNotificationRecord]) -> Void) { completion(deliveredSeed) }
            func fetchPending(completion: @escaping @Sendable ([DeliveredNotificationRecord]) -> Void) { completion(pendingSeed) }
        }

        let center = FakeNotificationCenter()
        let manager = ReflexNotificationManager(center: center)
        let originA = "https://mac-a.ts.net"
        let originB = "https://mac-b.ts.net"
        let scopeA = ReflexOriginScope.scope(for: originA)
        let scopeB = ReflexOriginScope.scope(for: originB)

        // Seed stale-origin notification to verify cold-start reconciliation cleans it up
        center.deliveredSeed = [
            DeliveredNotificationRecord(
                identifier: "reflex.approval.\(scopeB).inbox.1",
                deduplicationKey: "\(scopeB):inbox:1",
                revision: "old",
                originScope: scopeB
            )
        ]

        let ask = ItemInfo(
            id: 10,
            kind: "ask",
            pane: "pane-1",
            agent: "Claude",
            title: "Run?",
            body: "Run build?",
            options: [
                OptionInfo(key: "1", label: "Allow", action: ActionInfo(type: "press", pane: "pane-1", key: "1")),
                OptionInfo(key: "2", label: "Deny", action: ActionInfo(type: "press", pane: "pane-1", key: "2")),
            ],
            at: 1000,
            approvalNonce: "n-10",
            approveKey: "1",
            denyKey: "2"
        )
        let state = StateInfo(now: 1000, undo: 2000, herdr: true, folders: 1, agents: [], inbox: [ask], pending: [], receipts: [], feed: nil)

        // 1. Foreground focus checked BEFORE marking revision seen -> backgrounding still alerts!
        manager.updateForeground(true)
        manager.updateFocus(pane: "pane-1", desktopID: nil)
        manager.reconcile(state: state, desktops: [], isDemoMode: false, serverURLString: originA)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertTrue(center.addedRequests.isEmpty, "Focused foreground pane must suppress notification without consuming revision")
        XCTAssertTrue(center.removedDelivered.flatMap { $0 }.contains("reflex.approval.\(scopeB).inbox.1"), "Cold-start must prune stale-origin delivered notifications")

        // 2. Background app, fail first add -> must retry on next reconcile instead of consuming revision
        manager.updateForeground(false)
        center.failNextAdd = true
        manager.reconcile(state: state, desktops: [], isDemoMode: false, serverURLString: originA)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(center.addedRequests.count, 1)

        manager.reconcile(state: state, desktops: [], isDemoMode: false, serverURLString: originA)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(center.addedRequests.count, 2, "Failed UNUserNotificationCenter.add must retry on next reconcile")
        XCTAssertEqual(center.addedRequests.last?.identifier, "reflex.approval.\(scopeA).inbox.10")

        // 3. Subsequent reconcile with same revision does not duplicate
        manager.reconcile(state: state, desktops: [], isDemoMode: false, serverURLString: originA)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(center.addedRequests.count, 2)

        // 4. Changing server origin invalidates and removes delivered notifications from previous origin
        manager.updateOrigin(serverURLString: originB)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertTrue(center.removedDelivered.flatMap { $0 }.contains("reflex.approval.\(scopeA).inbox.10"))
    }

    func testClientEncodedAnswerAndDesktopControlJSONPayloads() throws {
        let client = ReflexAPIClient(base: URL(string: "https://mac-studio.ts.net")!, token: "tok-123")

        let answerReq = client.answerRequest(
            id: 42,
            key: "1",
            approvalNonce: "nonce-xyz",
            pane: "studio/pane-9",
            intent: "approve",
            source: "notification",
            authenticated: true,
            expiresAtMs: 999_999
        )
        XCTAssertEqual(answerReq.url?.path, "/api/answer")
        let answerData = try XCTUnwrap(answerReq.httpBody)
        let answerJSON = try XCTUnwrap(try JSONSerialization.jsonObject(with: answerData) as? [String: Any])
        XCTAssertEqual(answerJSON["item"] as? Int, 42)
        XCTAssertEqual(answerJSON["key"] as? String, "1")
        XCTAssertEqual(answerJSON["approvalNonce"] as? String, "nonce-xyz")
        XCTAssertEqual(answerJSON["pane"] as? String, "studio/pane-9")
        XCTAssertEqual(answerJSON["intent"] as? String, "approve")
        XCTAssertEqual(answerJSON["approveIntent"] as? Bool, true)
        XCTAssertEqual(answerJSON["denyIntent"] as? Bool, false)
        XCTAssertEqual(answerJSON["source"] as? String, "notification")
        XCTAssertEqual(answerJSON["authenticated"] as? Bool, true)
        XCTAssertEqual(answerJSON["expiresAtMs"] as? Int, 999_999)

        let controlReq = client.desktopControlRequest(
            machine: "this-mac",
            action: "deny",
            requestId: "cua-req-9",
            source: "notification",
            authenticated: true
        )
        XCTAssertEqual(controlReq.url?.path, "/api/desktops/control")
        let controlData = try XCTUnwrap(controlReq.httpBody)
        let controlJSON = try XCTUnwrap(try JSONSerialization.jsonObject(with: controlData) as? [String: Any])
        XCTAssertEqual(controlJSON["machine"] as? String, "this-mac")
        XCTAssertEqual(controlJSON["id"] as? String, "cua-req-9")
        XCTAssertEqual(controlJSON["requestId"] as? String, "cua-req-9")
        XCTAssertEqual(controlJSON["action"] as? String, "deny")
        XCTAssertEqual(controlJSON["intent"] as? String, "deny")
        XCTAssertEqual(controlJSON["denyIntent"] as? Bool, true)
        XCTAssertEqual(controlJSON["source"] as? String, "notification")
        XCTAssertEqual(controlJSON["authenticated"] as? Bool, true)
    }

    @MainActor
    func testDeepLinkStrictParsingInventoryValidationTTLExpiryAndBridgeParsers() throws {
        // Strict single-segment decoding: accept valid, reject traversal / multi-segment / empty
        XCTAssertEqual(ReflexDeepLink.parse(try XCTUnwrap(URL(string: "reflex://desktop/mac-studio"))), .desktop(id: "mac-studio"))
        XCTAssertEqual(ReflexDeepLink.parse(try XCTUnwrap(URL(string: "reflex://pair"))), .pair)
        XCTAssertEqual(ReflexDeepLink.parse(try XCTUnwrap(URL(string: "reflex://desktops"))), .desktops)
        XCTAssertEqual(
            ReflexDeepLink.parse(try XCTUnwrap(URL(string: "reflex://approval/42?pane=core:pane-1&machine=studio&mode=show"))),
            .approval(id: "42", pane: "core:pane-1", machine: "studio", mode: "show")
        )
        XCTAssertNil(ReflexDeepLink.parse(try XCTUnwrap(URL(string: "https://example.com/desktop/mac"))))
        XCTAssertNil(ReflexDeepLink.parse(try XCTUnwrap(URL(string: "reflex://desktop/"))))
        XCTAssertNil(ReflexDeepLink.parse(try XCTUnwrap(URL(string: "reflex://desktop/a/b"))))
        XCTAssertNil(ReflexDeepLink.parse(try XCTUnwrap(URL(string: "reflex://desktop/.."))))
        XCTAssertNil(ReflexDeepLink.parse(try XCTUnwrap(URL(string: "reflex://desktop/%2E%2E"))))
        XCTAssertNil(ReflexDeepLink.parse(try XCTUnwrap(URL(string: "reflex://desktop/foo%2Fbar"))))

        // Cold-launch desktop deep link waits for inventory before setting pendingDesktopOpenID, then expires on TTL
        let store = ReflexMobileStore(demoMode: false)
        let t0 = Date(timeIntervalSince1970: 1_700_000_000)
        store.handleDeepLink(.desktop(id: "this-mac"), now: t0)
        XCTAssertEqual(store.pendingDeepLink, .desktop(id: "this-mac"))
        XCTAssertNil(store.pendingDesktopOpenID, "Must validate against paired desktop inventory before dispatching open")
        XCTAssertFalse(store.expirePendingDeepLinkIfNeeded(now: t0.addingTimeInterval(5)))
        XCTAssertTrue(store.expirePendingDeepLinkIfNeeded(now: t0.addingTimeInterval(20)))
        XCTAssertNil(store.pendingDeepLink)

        // With loaded inventory, known desktop validates and opens; unknown desktop is rejected cleanly
        store.desktops = [
            DesktopInfo(cua: nil, id: "this-mac", name: "Mac Studio", local: true, online: true, host: nil, os: "macos", model: "Mac", phase: "running", viewers: 1)
        ]
        store.hasLoadedDesktopInventory = true
        store.handleDeepLink(.desktop(id: "nonexistent-mac"), now: t0)
        XCTAssertNil(store.pendingDeepLink)
        XCTAssertNil(store.pendingDesktopOpenID)

        store.handleDeepLink(.desktop(id: "this-mac"), now: t0)
        XCTAssertEqual(store.selectedTab, .desktops)
        XCTAssertEqual(store.pendingDesktopOpenID, "this-mac")
        store.consumePendingDesktopOpen(id: "this-mac")
        XCTAssertNil(store.pendingDesktopOpenID)
        XCTAssertNil(store.pendingDeepLink)

        // JS confirmation parser for window.__reflexOpenDesktop
        XCTAssertTrue(DesktopBridgeEventParser.didConfirmDesktopOpen(result: ["ok": true], error: nil))
        XCTAssertFalse(DesktopBridgeEventParser.didConfirmDesktopOpen(result: ["ok": false], error: nil))
        XCTAssertFalse(DesktopBridgeEventParser.didConfirmDesktopOpen(result: nil, error: nil))
        XCTAssertFalse(DesktopBridgeEventParser.didConfirmDesktopOpen(result: ["ok": true], error: NSError(domain: "WK", code: 1)))

        // Web bridge lock / unlock-request parsers
        XCTAssertEqual(DesktopBridgeEventParser.lockedValue(from: ["locked": true]), true)
        XCTAssertEqual(DesktopBridgeEventParser.lockedValue(from: ["hostLocked": false]), false)
        XCTAssertNil(DesktopBridgeEventParser.lockedValue(from: ["event": "ready"]))
        XCTAssertTrue(DesktopBridgeEventParser.isUnlockRequest(["event": "unlock-request"]))
        XCTAssertTrue(DesktopBridgeEventParser.isUnlockRequest(["action": "unlock-request"]))
        XCTAssertFalse(DesktopBridgeEventParser.isUnlockRequest(["action": "toggleFullscreen"]))
    }

    func testWidgetSnapshotEncodingDecodingAndEmptyURLRouting() throws {
        // Empty/unpaired widget link MUST route to reflex://pair (never hardcoded this-mac)
        XCTAssertEqual(ReflexDeepLink.pair.url?.absoluteString, "reflex://pair")
        XCTAssertNotEqual(ReflexDeepLink.pair.url?.absoluteString, "reflex://desktop/this-mac")

        let suite = "ai.reflex.tests.widget.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let now = Date(timeIntervalSince1970: 1_767_122_400)
        // Real daemon emits phase == "running" (daemon/native/src/desktop.rs); also accept "live"
        let runningDesktop = DesktopInfo(
            cua: nil,
            id: "this-mac",
            name: "Mac Studio",
            local: true,
            online: true,
            host: "mac-studio.ts.net",
            os: "macos",
            model: "Mac Studio",
            phase: "running",
            viewers: 1
        )
        let readyDesktop = DesktopInfo(
            cua: nil,
            id: "mac-mini",
            name: "Mac mini",
            local: false,
            online: true,
            host: "mac-mini.ts.net",
            os: "macos",
            model: "Mac mini",
            phase: "ready",
            viewers: 0
        )
        let agents: [AgentInfo] = [
            AgentInfo(pane: "core:pane-1", name: "claude", kind: "claude", status: "working", cwd: "/tmp", title: "Work", seq: 1, session: "s1", parent: nil, profile: nil, blockKind: nil),
            AgentInfo(pane: "core:pane-2", name: "codex", kind: "codex", status: "blocked", cwd: "/tmp", title: "Ask", seq: 2, session: "s2", parent: nil, profile: nil, blockKind: "ask"),
        ]

        let snapshot = ReflexWidgetSnapshotStore.buildSnapshot(
            desktops: [runningDesktop, readyDesktop],
            agents: agents,
            lockedDesktopIDs: ["this-mac"],
            now: now
        )
        XCTAssertEqual(snapshot.machines.count, 2)
        XCTAssertEqual(snapshot.machines[0].id, "this-mac")
        XCTAssertEqual(snapshot.machines[0].name, "Mac Studio")
        XCTAssertTrue(snapshot.machines[0].online)
        XCTAssertTrue(snapshot.machines[0].live, "phase == 'running' from daemon/native/src/desktop.rs must be treated as live")
        XCTAssertTrue(snapshot.machines[0].locked)
        XCTAssertEqual(snapshot.machines[0].workingAgents, 1)
        XCTAssertEqual(snapshot.machines[0].blockedAgents, 1)
        XCTAssertFalse(snapshot.machines[1].live, "phase == 'ready' must not be reported as live")

        XCTAssertTrue(ReflexWidgetSnapshotStore.save(snapshot, defaults: defaults))
        let loaded = try XCTUnwrap(ReflexWidgetSnapshotStore.load(defaults: defaults))
        XCTAssertEqual(loaded, snapshot)

        ReflexWidgetSnapshotStore.clear(defaults: defaults)
        XCTAssertNil(ReflexWidgetSnapshotStore.load(defaults: defaults))
    }
}
