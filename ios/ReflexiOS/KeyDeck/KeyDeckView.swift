import ReflexShared
import SwiftUI

// Playful Mac Virtual Keyboard ("Reflex KeyDeck") — docs/mobile-nimvo-ux-spec.md Section 3.
//
// 3-Layer Nested Architecture:
//   Layer 1: Outer Frosted Deck Shell (24pt / 22pt continuous radius + centered grabber)
//   Strip  : 44pt Top Accessory Strip (Frontmost Mac App shortcuts + Dictation Commit Capsule / Clamshell Bar)
//   Layer 2: Recessed Double-Bordered Inner Keywell (14–15pt continuous radius, hairline + inner shadow)
//   Layer 3: Continuous-Corner Soft-Matte Keycaps (SF Pro Rounded, inverted dual legends, electric-blue LED glow)
// + Floating Live Dictation Glass Pill hovering 8pt directly above the deck shell.

public struct KeyDeckView: View {
    public let layoutStyle: KeyDeckLayoutStyle
    public let mode: KeyDeckMode
    @ObservedObject public var state: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var availableHeight: CGFloat?
    public var onOutput: (KeyDeckOutputEvent) -> Void
    public var onOpenMenu: (() -> Void)?
    public var onToggleTrackpad: (() -> Void)?
    public var onSwitchApp: ((FrontmostAppContext) -> Void)?
    public var onExitRemote: (() -> Void)?
    public var blockedAgentCount: Int
    public var onOpenPeekAgent: (() -> Void)?

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce

    public init(
        layoutStyle: KeyDeckLayoutStyle,
        mode: KeyDeckMode,
        state: KeyDeckState,
        speech: KeyDeckSpeechEngine,
        availableHeight: CGFloat? = nil,
        onOutput: @escaping (KeyDeckOutputEvent) -> Void,
        onOpenMenu: (() -> Void)? = nil,
        onToggleTrackpad: (() -> Void)? = nil,
        onSwitchApp: ((FrontmostAppContext) -> Void)? = nil,
        onExitRemote: (() -> Void)? = nil,
        blockedAgentCount: Int = 0,
        onOpenPeekAgent: (() -> Void)? = nil
    ) {
        self.layoutStyle = layoutStyle
        self.mode = mode
        self.state = state
        self.speech = speech
        self.availableHeight = availableHeight
        self.onOutput = onOutput
        self.onOpenMenu = onOpenMenu
        self.onToggleTrackpad = onToggleTrackpad
        self.onSwitchApp = onSwitchApp
        self.onExitRemote = onExitRemote
        self.blockedAgentCount = blockedAgentCount
        self.onOpenPeekAgent = onOpenPeekAgent
    }

    private var isClamshell: Bool { layoutStyle == .fullClamshell }
    private var topRadius: CGFloat { isClamshell ? MeniscusMetrics.deckTopRadiusClamshell : MeniscusMetrics.deckTopRadiusPortrait }
    private var keywellRadius: CGFloat { isClamshell ? MeniscusMetrics.keywellRadiusClamshell : MeniscusMetrics.keywellRadiusPortrait }
    private var gapH: CGFloat { isClamshell ? MeniscusMetrics.keyGapClamshellH : MeniscusMetrics.keyGapPortraitH }
    private var gapV: CGFloat { isClamshell ? MeniscusMetrics.keyGapClamshellV : MeniscusMetrics.keyGapPortraitV }

    private var activeRows: [KeyRowSpec] {
        if isClamshell { return KeyDeckLayouts.fullClamshell }
        return state.layer == .primary ? KeyDeckLayouts.compactPortraitPrimary : KeyDeckLayouts.compactPortraitSymbols
    }

    public var body: some View {
        VStack(spacing: 8) {
            // Floating Live Dictation Glass Pill directly above tray (Section 3.5 State 2)
            if speech.isDictating {
                liveDictationPill
                    .padding(.horizontal, 12)
                    .transition(.surface(reduce: reduce))
            }

            // Expandable App-Shortcut Drawer above keywell when chevron tapped
            if state.showShortcutDrawer {
                shortcutDrawerBar
                    .padding(.horizontal, 10)
                    .transition(.surface(reduce: reduce))
            }

            // Layer 1 — Outer Frosted Deck Shell
            VStack(spacing: isClamshell ? 4 : 6) {
                if !isClamshell {
                    MeniscusGrabber()
                        .padding(.top, 7)
                }

                // 44pt Top Accessory Strip
                if isClamshell {
                    clamshellAccessoryStrip
                        .frame(height: MeniscusMetrics.accessoryBarHeight)
                        .padding(.horizontal, 10)
                        .padding(.top, 2)
                } else {
                    portraitAccessoryStrip
                        .frame(height: MeniscusMetrics.accessoryBarHeight)
                        .padding(.horizontal, 10)
                }

                // Layer 2 — Continuous Etched-Glass Keywell (tight flush 1.75–2pt grid seams)
                keywellGrid
                    .padding(2.5)
                    .meniscusKeywell(radius: keywellRadius)
                    .padding(.horizontal, 8)
                    .padding(.bottom, 6)
            }
            .meniscusDeckShell(topRadius: topRadius)
        }
        .animation(Motion.pick(Motion.swap, reduce: reduce), value: speech.isDictating)
        .animation(Motion.pick(Motion.enter, reduce: reduce), value: state.showShortcutDrawer)
        .sheet(isPresented: $state.showShortcutBuilder) {
            ShortcutBuilderSheet(
                state: state,
                mode: mode,
                onTry: { shortcut in
                    state.runShortcut(shortcut, mode: mode, handler: onOutput)
                }
            )
        }
        .sheet(isPresented: $speech.showDictationHistory) {
            DictationHistorySheet(speech: speech) { text in
                onOutput(.commitDictationText(text, pressReturn: false))
            }
        }
    }

    // MARK: - Floating Live Dictation Glass Pill

    private var liveDictationPill: some View {
        HStack(spacing: 10) {
            // Audio-reactive 4-bar waveform
            HStack(spacing: 2.5) {
                ForEach(0..<4, id: \.self) { idx in
                    let h = max(4, min(16, (speech.waveformLevels.indices.contains(idx) ? speech.waveformLevels[idx] : 0.3) * 16))
                    Capsule()
                        .fill(Tone.working)
                        .frame(width: 3, height: h)
                        .animation(reduce ? nil : .easeOut(duration: 0.14), value: h)
                }
            }
            .frame(width: 22, height: 18)

            // Head-truncated streaming transcript so latest words stay visible
            Text(speech.liveTranscript.isEmpty ? "Listening on-device…" : speech.liveTranscript)
                .font(Type.dictationLive)
                .foregroundStyle(speech.liveTranscript.isEmpty ? Color.secondary : Color.primary)
                .lineLimit(1)
                .truncationMode(.head)
                .frame(maxWidth: .infinity, alignment: .leading)

            // Tappable language chip
            Button {
                speech.cycleLanguage()
            } label: {
                Text(speech.activeLanguageLabel)
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(Color.primary.opacity(0.9))
                    .padding(.horizontal, 10)
                    .frame(height: 26)
                    .background(Color.primary.opacity(0.12), in: Capsule())
            }
            .buttonStyle(Pressable())
        }
        .padding(.horizontal, 12)
        .frame(height: 44)
        .meniscusGlassCapsule()
    }

    // MARK: - Portrait 40pt Accessory Strip (Real Working Shortcuts + Dynamic Edge Fade + Mic)

    private var portraitAccessoryStrip: some View {
        HStack(spacing: 8) {
            // Remote Desktop back/disconnect action lives right above the keyboard
            if mode == .desktop, let onExitRemote {
                Button {
                    MeniscusHaptics.shared.keyTap()
                    onExitRemote()
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Color.primary.opacity(0.9))
                        .frame(width: 32, height: 32)
                        .meniscusGlass(Circle(), interactive: true)
                }
                .buttonStyle(Pressable())
                .accessibilityLabel("Disconnect Remote Mac")
            }

            // Left overflow menu
            Menu {
                Button {
                    state.toggleLayer()
                } label: {
                    Label(state.layer == .primary ? "Symbols & F1–F12" : "ABC Keyboard", systemImage: "textformat.123")
                }
                Button {
                    state.showCornerFlicks.toggle()
                } label: {
                    Label(state.showCornerFlicks ? "Hide Corner Flicks" : "Show Corner Flicks", systemImage: "arrow.up.right.square")
                }
                Button {
                    state.showShortcutBuilder = true
                } label: {
                    Label("New Shortcut…", systemImage: "command")
                }
                Divider()
                Button {
                    pasteFromClipboard()
                } label: {
                    Label("Paste from iPhone", systemImage: "doc.on.clipboard")
                }
                if let onOpenMenu {
                    Button(action: onOpenMenu) {
                        Label("Keyboard & Controls Settings", systemImage: "gearshape")
                    }
                }
                Button {
                    onOutput(.dismissKeyboard)
                } label: {
                    Label("Dismiss Keyboard", systemImage: "keyboard.chevron.compact.down")
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Color.primary.opacity(0.84))
                    .frame(width: 30, height: 30)
                    .contentShape(Circle())
            }

            // Real, pixel-centered scrollable shortcut strip with dynamic horizontal edge fade
            workingShortcutStrip(isClamshellStrip: false)

            if mode == .desktop, !speech.isDictating, let onOpenPeekAgent {
                Button {
                    MeniscusHaptics.shared.keyTap()
                    onOpenPeekAgent()
                } label: {
                    HStack(spacing: 4) {
                        AgentBead(status: blockedAgentCount > 0 ? "blocked" : "working", size: 7.5)
                        if blockedAgentCount > 0 {
                            Text("\(blockedAgentCount)")
                                .font(.system(size: 11, weight: .semibold, design: .rounded))
                                .foregroundStyle(Tone.blocked)
                        }
                    }
                    .padding(.horizontal, 8)
                    .frame(height: 32)
                    .meniscusGlassCapsule(interactive: true)
                }
                .buttonStyle(Pressable())
                .accessibilityLabel(blockedAgentCount > 0 ? "\(blockedAgentCount) agents waiting" : "Peek agents")
            }

            if speech.isDictating {
                // Dictation Commit Capsule: [ × | ↵ | (✓) ]
                HStack(spacing: 4) {
                    Button {
                        speech.cancelDictation()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Color.primary.opacity(0.85))
                            .frame(width: 30, height: 30)
                    }
                    .buttonStyle(Pressable())
                    .accessibilityLabel("Cancel dictation")

                    Button {
                        let text = speech.commitDictation()
                        if !text.isEmpty {
                            onOutput(.commitDictationText(text, pressReturn: true))
                        }
                    } label: {
                        Image(systemName: "return")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Color.primary.opacity(0.92))
                            .frame(width: 30, height: 30)
                    }
                    .buttonStyle(Pressable())
                    .accessibilityLabel("Commit dictation and press Return")

                    Button {
                        let text = speech.commitDictation()
                        if !text.isEmpty {
                            onOutput(.commitDictationText(text, pressReturn: false))
                        }
                    } label: {
                        Image(systemName: "checkmark")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(MeniscusPalette.commitPrimaryInk(scheme))
                            .frame(width: 32, height: 32)
                            .background(MeniscusPalette.commitPrimaryBg(scheme), in: Circle())
                    }
                    .buttonStyle(Pressable())
                    .accessibilityLabel("Commit dictation")
                }
                .padding(.horizontal, 4)
                .frame(height: 36)
                .meniscusGlassCapsule()
                .transition(.scale(scale: 0.92).combined(with: .opacity))
            } else {
                // Crisp high-contrast circular Mic button with clean breathing room from shortcut strip
                micControlButton(size: 34, clamshellStyle: true)
            }

            // Trackpad / Dismiss toggle
            Button {
                MeniscusHaptics.shared.keyTap()
                if let onToggleTrackpad {
                    onToggleTrackpad()
                } else {
                    onOutput(mode == .desktop ? .switchToTrackpad : .dismissKeyboard)
                }
            } label: {
                Image(systemName: mode == .desktop ? "rectangle.and.hand.point.up.left.filled" : "keyboard.chevron.compact.down")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Color.primary.opacity(0.88))
                    .frame(width: 34, height: 34)
                    .meniscusGlass(Circle(), interactive: true)
            }
            .buttonStyle(Pressable())
            .accessibilityLabel(mode == .desktop ? "Switch to trackpad" : "Hide keyboard")
        }
    }

    /// Real, pixel-centered working shortcut controls (`Esc`, `⇧Tab`, `⌃C`, `⌃D`, `/clear`, `git status`,
    /// `Paste`, user shortcuts, `+`, `F1–12` in terminal mode; `⌘Space`, `⌘Tab`, `⌘C`, `⌘V`, `⌘Z`, `⌃↑`,
    /// `Paste`, user shortcuts, `+` in desktop mode). Zero fake pinned app icons!
    private func workingShortcutStrip(isClamshellStrip: Bool) -> some View {
        let presets = KeyDeckShortcutPresets.actions(for: mode)
        let fnActive = isClamshellStrip ? state.modifiers.isActive(.function) : (state.layer == .symbolsAndFn)

        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .center, spacing: 6) {
                ForEach(presets) { sc in
                    shortcutChipButton(label: sc.displayLabel, active: false) {
                        state.runShortcut(sc, mode: mode, handler: onOutput)
                    }
                }

                // Real clipboard paste action
                shortcutChipButton(label: "Paste", systemImage: "doc.on.clipboard", active: false) {
                    pasteFromClipboard()
                }

                // User custom shortcuts
                ForEach(state.userShortcuts) { sc in
                    shortcutChipButton(label: sc.displayLabel, active: false) {
                        state.runShortcut(sc, mode: mode, handler: onOutput)
                    }
                    .contextMenu {
                        Button(role: .destructive) {
                            state.removeShortcut(id: sc.id)
                        } label: {
                            Label("Remove Shortcut", systemImage: "trash")
                        }
                    }
                }

                // "+" Custom Shortcut Builder
                Button {
                    MeniscusHaptics.shared.keyTap()
                    state.showShortcutBuilder = true
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 12.5, weight: .bold))
                        .foregroundStyle(Tone.working)
                        .frame(width: 30, height: 30, alignment: .center)
                        .background(
                            Tone.working.opacity(scheme == .dark ? 0.18 : 0.12),
                            in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .strokeBorder(Tone.working.opacity(0.32), lineWidth: 0.7)
                        )
                }
                .buttonStyle(Pressable())
                .accessibilityLabel("Add custom shortcut")

                // F1–12 / Symbols layer toggle
                shortcutChipButton(
                    label: fnActive && !isClamshellStrip ? "ABC" : "F1–12",
                    active: fnActive
                ) {
                    if isClamshellStrip {
                        MeniscusHaptics.shared.modifierToggle()
                        state.modifiers.tap(.function)
                    } else {
                        state.toggleLayer()
                    }
                }
            }
            .padding(.horizontal, 2)
        }
        .horizontalEdgeFade(width: 24)
        .frame(maxWidth: .infinity)
        .frame(height: 32)
    }

    private func shortcutChipButton(
        label: String,
        systemImage: String? = nil,
        active: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button {
            action()
        } label: {
            HStack(alignment: .center, spacing: 4) {
                if let systemImage {
                    Image(systemName: systemImage)
                        .font(.system(size: 11, weight: .semibold))
                }
                Text(label)
                    .font(.system(size: 12, weight: .semibold, design: .monospaced))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .foregroundStyle(active ? Color.white : Color.primary.opacity(0.88))
            .padding(.horizontal, 9.5)
            .frame(height: 30, alignment: .center)
            .background(
                active ? Tone.keyPressedGlow : MeniscusPalette.keyFill(scheme),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(active ? Color.white.opacity(0.28) : MeniscusPalette.keyRim(scheme), lineWidth: 0.7)
            )
        }
        .buttonStyle(Pressable())
    }

    private func pasteFromClipboard() {
        MeniscusHaptics.shared.keyTap()
        if let text = UIPasteboard.general.string, !text.isEmpty {
            onOutput(.commitDictationText(text, pressReturn: false))
        }
    }

    // MARK: - Clamshell 40pt Top Accessory Strip (Zero Fake Pinned Apps; Language Badge Dictation-Only)

    private var clamshellAccessoryStrip: some View {
        HStack(alignment: .center, spacing: 8) {
            // Language badge ONLY appears when dictation is active
            if speech.isDictating {
                Button {
                    speech.cycleLanguage()
                } label: {
                    HStack(spacing: 3) {
                        Text(speech.activeLocaleIdentifier.prefix(2).uppercased())
                            .font(.system(size: 11.5, weight: .semibold, design: .rounded))
                        Image(systemName: "chevron.down")
                            .font(.system(size: 8.5, weight: .bold))
                    }
                    .fixedSize(horizontal: true, vertical: false)
                    .foregroundStyle(Color.primary.opacity(0.90))
                    .padding(.horizontal, 9)
                    .frame(height: 30, alignment: .center)
                    .background(Tone.working.opacity(0.18), in: Capsule())
                    .overlay(Capsule().strokeBorder(Tone.working.opacity(0.35), lineWidth: 0.7))
                }
                .buttonStyle(Pressable())
                .transition(.scale(scale: 0.9).combined(with: .opacity))
            }

            // Real, pixel-centered working shortcut strip with dynamic horizontal edge fade
            workingShortcutStrip(isClamshellStrip: true)

            // Right Clamshell Controls: Dictation commit OR Mic + Shortcuts + Return + Trackpad + Overflow
            HStack(alignment: .center, spacing: 6) {
                if speech.isDictating {
                    HStack(spacing: 4) {
                        Button { speech.cancelDictation() } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 12, weight: .semibold))
                                .frame(width: 28, height: 28)
                        }
                        Button {
                            let t = speech.commitDictation()
                            if !t.isEmpty { onOutput(.commitDictationText(t, pressReturn: true)) }
                        } label: {
                            Image(systemName: "return")
                                .font(.system(size: 12, weight: .semibold))
                                .frame(width: 28, height: 28)
                        }
                        Button {
                            let t = speech.commitDictation()
                            if !t.isEmpty { onOutput(.commitDictationText(t, pressReturn: false)) }
                        } label: {
                            Image(systemName: "checkmark")
                                .font(.system(size: 12, weight: .bold))
                                .foregroundStyle(MeniscusPalette.commitPrimaryInk(scheme))
                                .frame(width: 30, height: 30)
                                .background(MeniscusPalette.commitPrimaryBg(scheme), in: Circle())
                        }
                    }
                    .padding(.horizontal, 4)
                    .frame(height: 34)
                    .meniscusGlassCapsule()
                } else {
                    micControlButton(size: 32, clamshellStyle: true)
                }

                clamshellMiniButton("square.grid.2x2", label: "Shortcuts") {
                    state.showShortcutDrawer.toggle()
                }
                clamshellMiniButton("return", label: "Return") {
                    MeniscusHaptics.shared.keyTap()
                    state.emitKey(key: "Enter", code: "Enter", mode: mode, handler: onOutput)
                }
                clamshellMiniButton(
                    mode == .desktop ? "rectangle.split.2x1" : "keyboard.chevron.compact.down",
                    label: mode == .desktop ? "Toggle Trackpad" : "Hide Keyboard"
                ) {
                    if let onToggleTrackpad { onToggleTrackpad() } else { onOutput(mode == .desktop ? .switchToTrackpad : .dismissKeyboard) }
                }
                clamshellMiniButton("ellipsis", label: "More") {
                    if let onOpenMenu { onOpenMenu() } else { state.showShortcutBuilder = true }
                }
            }
        }
    }

    private func clamshellMiniButton(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button {
            MeniscusHaptics.shared.keyTap()
            action()
        } label: {
            Image(systemName: symbol)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(Color.primary.opacity(0.86))
                .frame(width: 28, height: 28)
                .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 7.5, style: .continuous))
        }
        .buttonStyle(Pressable())
        .accessibilityLabel(label)
    }

    // MARK: - Shared Mic Button with Long-Press Liquid Glass Context Menu

    private func micControlButton(size: CGFloat, clamshellStyle: Bool) -> some View {
        let isMacMic = speech.macMicState.isLive
        return Button {
            if isMacMic {
                speech.toggleMacMic()
            } else {
                speech.startDictation()
            }
        } label: {
            Image(systemName: isMacMic ? "mic.fill" : "mic")
                .font(.system(size: size * 0.44, weight: .semibold))
                .foregroundStyle(
                    isMacMic
                        ? Color.white
                        : (clamshellStyle ? MeniscusPalette.commitPrimaryInk(scheme) : Color.primary.opacity(0.92))
                )
                .frame(width: size, height: size)
                .background {
                    if isMacMic {
                        Circle()
                            .fill(MeniscusPalette.micLiveAccent(scheme))
                            .shadow(color: Tone.micLive.opacity(0.6), radius: 8)
                    } else if clamshellStyle {
                        Circle().fill(MeniscusPalette.commitPrimaryBg(scheme))
                    } else {
                        Circle().fill(Color.clear)
                    }
                }
                .modifier(ConditionalGlassCircle(apply: !isMacMic && !clamshellStyle))
        }
        .buttonStyle(Pressable())
        .contextMenu {
            Button {
                speech.showDictationHistory = true
            } label: {
                Label("Dictation History", systemImage: "clock.arrow.circlepath")
            }
            if let last = speech.history.first {
                Button {
                    onOutput(.commitDictationText(last.text, pressReturn: false))
                } label: {
                    Label("Type Last Dictation Again", systemImage: "text.cursor")
                }
            }
            Divider()
            Button {
                speech.toggleMacMic()
            } label: {
                Label(
                    isMacMic ? "Stop Mac Microphone" : "Use as Mac Mic (Reflex Microphone)",
                    systemImage: "waveform.badge.mic"
                )
            }
            Button {
                speech.startDictation()
            } label: {
                Label("Start On-Device Dictation", systemImage: "mic")
            }
        }
        .accessibilityLabel(isMacMic ? "Mac microphone active" : "Start dictation")
    }

    // MARK: - Shortcut Drawer

    private var shortcutDrawerBar: some View {
        let all = KeyDeckShortcutPresets.actions(for: mode) + state.userShortcuts
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(all) { sc in
                    Button {
                        state.runShortcut(sc, mode: mode, handler: onOutput)
                    } label: {
                        Text(sc.displayLabel)
                            .font(Type.shortcutChip)
                            .foregroundStyle(Color.primary)
                            .padding(.horizontal, 11)
                            .frame(height: 30)
                            .background(Color.primary.opacity(0.10), in: Capsule())
                    }
                    .buttonStyle(Pressable())
                }

                Button {
                    state.showShortcutBuilder = true
                } label: {
                    Label("New shortcut", systemImage: "plus")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Tone.working)
                        .padding(.horizontal, 11)
                        .frame(height: 30)
                        .background(Tone.working.opacity(0.16), in: Capsule())
                }
                .buttonStyle(Pressable())
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
        }
        .horizontalEdgeFade(width: 24)
        .meniscusGlassCapsule()
    }

    // MARK: - Layer 2 & 3: Recessed Keywell + Zero-Relayout Soft-Matte Keycap Grid

    private var keywellGrid: some View {
        let rows = activeRows
        let totalFactors = rows.reduce(CGFloat(0)) { $0 + $1.heightFactor }
        let scaleMul = state.heightScale.heightMultiplier
        let baseRowH: CGFloat = {
            if let avail = availableHeight {
                let gridH = max(165, avail - (isClamshell ? 64 : 74) - CGFloat(rows.count - 1) * gapV)
                return max(isClamshell ? 30 : 35, min(isClamshell ? 46 : 52, (gridH / totalFactors) * scaleMul))
            }
            return (isClamshell ? 39 : 42) * scaleMul
        }()

        return VStack(spacing: gapV) {
            ForEach(rows) { row in
                KeyRowView(
                    row: row,
                    rowHeight: (baseRowH * row.heightFactor).rounded(),
                    gapH: gapH,
                    isClamshell: isClamshell,
                    mode: mode,
                    state: state,
                    onOutput: onOutput
                )
            }
        }
    }
}

private struct ConditionalGlassCircle: ViewModifier {
    var apply: Bool
    func body(content: Content) -> some View {
        if apply {
            content.meniscusGlass(Circle(), interactive: true)
        } else {
            content
        }
    }
}

// MARK: - Single Key Row

private struct KeyRowView: View {
    let row: KeyRowSpec
    let rowHeight: CGFloat
    let gapH: CGFloat
    let isClamshell: Bool
    let mode: KeyDeckMode
    @ObservedObject var state: KeyDeckState
    let onOutput: (KeyDeckOutputEvent) -> Void

    var body: some View {
        GeometryReader { geo in
            let totalWeight = row.keys.reduce(CGFloat(0)) { $0 + $1.weight }
            let usableW = max(1, geo.size.width - gapH * CGFloat(max(0, row.keys.count - 1)))
            HStack(spacing: gapH) {
                ForEach(row.keys) { spec in
                    let w = (usableW * (spec.weight / totalWeight))
                    if case .arrowCluster = spec.role {
                        InvertedTArrowCluster(
                            width: w,
                            height: rowHeight,
                            gap: 1.75,
                            mode: mode,
                            state: state,
                            onOutput: onOutput
                        )
                    } else {
                        KeyCapTileView(
                            spec: spec,
                            width: w,
                            height: rowHeight,
                            isClamshell: isClamshell,
                            isFnRow: row.heightFactor < 0.8,
                            mode: mode,
                            state: state,
                            onOutput: onOutput
                        )
                    }
                }
            }
        }
        .frame(height: rowHeight)
    }
}

// MARK: - Individual Playful Mac Keycap Tile

private struct KeyCapTileView: View {
    let spec: KeyCapSpec
    let width: CGFloat
    let height: CGFloat
    let isClamshell: Bool
    let isFnRow: Bool
    let mode: KeyDeckMode
    @ObservedObject var state: KeyDeckState
    let onOutput: (KeyDeckOutputEvent) -> Void

    @Environment(\.colorScheme) private var scheme
    @State private var isPressed = false
    @State private var showHoldPreview = false
    @State private var activeFlick: String? = nil
    @State private var pressToken = 0
    @State private var repeatTask: Task<Void, Never>? = nil
    @State private var didRepeat = false

    private var cornerRadius: CGFloat {
        if isFnRow { return MeniscusMetrics.keycapFnRadius }
        return isClamshell ? MeniscusMetrics.keycapRadiusClamshell : MeniscusMetrics.keycapRadiusPortrait
    }

    private var modifierState: ModifierMode {
        if case .modifier(let kind, _) = spec.role {
            return state.modifiers.mode(for: kind)
        }
        return .off
    }

    private var isKeyLit: Bool {
        isPressed || state.activeKeyID == spec.id
    }

    private var fillColor: Color {
        if isKeyLit {
            return MeniscusPalette.keyPressedGlow(scheme)
        }
        switch modifierState {
        case .locked:
            return Tone.keyLocked
        case .oneShot:
            return Tone.keyLatched
        case .off:
            return spec.isModifierStyle ? MeniscusPalette.keyModFill(scheme) : MeniscusPalette.keyFill(scheme)
        }
    }

    private var inkPrimary: Color {
        if isKeyLit || modifierState.isActive { return .white }
        return MeniscusPalette.keyLegendPrimary(scheme)
    }

    private var inkModifier: Color {
        if isKeyLit || modifierState.isActive { return .white }
        return MeniscusPalette.keyLegendModifier(scheme)
    }

    private var inkSecondary: Color {
        if isKeyLit || modifierState.isActive { return .white.opacity(0.75) }
        return MeniscusPalette.keyLegendSecondary(scheme)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        ZStack {
            // Flat, airy soft-translucent keycap (0.5pt hairline, crisp electric-blue LED glow on press)
            shape
                .fill(fillColor)
                .overlay {
                    shape
                        .strokeBorder(
                            isKeyLit ? Color.white.opacity(0.32) : MeniscusPalette.keyRim(scheme),
                            lineWidth: 0.5
                        )
                }
                // Locked modifier glowing white 2pt LED bottom bar
                .overlay(alignment: .bottom) {
                    if modifierState == .locked {
                        Capsule()
                            .fill(Color.white)
                            .frame(width: max(12, width * 0.42), height: 2)
                            .padding(.bottom, 2)
                    }
                }
                .shadow(
                    color: isKeyLit
                        ? MeniscusPalette.keyPressedGlow(scheme).opacity(isClamshell ? 0.72 : 0.48)
                        : .clear,
                    radius: isKeyLit ? (isClamshell ? 14 : 8) : 0,
                    y: 0
                )

            // Key legend content
            keyLegend

            // Optional Code Keys corner flick hints in Compact Portrait
            if !isClamshell && state.showCornerFlicks && !spec.flicks.isEmpty {
                cornerFlickHints
            }
        }
        .frame(width: width, height: height)
        .scaleEffect(isKeyLit ? 0.96 : 1.0)
        .animation(.easeOut(duration: isKeyLit ? 0.01 : 0.11), value: isKeyLit)
        .overlay(alignment: .top) {
            if state.showKeyCallout && !isClamshell && (showHoldPreview || activeFlick != nil) {
                let preview = activeFlick ?? primaryPreviewLabel
                Text(preview)
                    .font(.system(size: 20, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .frame(minWidth: max(38, width + 8), minHeight: 42)
                    .padding(.horizontal, 6)
                    .background(Tone.keyPressedGlow, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .shadow(color: Tone.keyPressedGlow.opacity(0.55), radius: 12, y: 2)
                    .offset(y: -(height + 8))
                    .allowsHitTesting(false)
            }
        }
        .zIndex(showHoldPreview || activeFlick != nil ? 40 : (isPressed ? 10 : 0))
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { value in
                    if !isPressed {
                        isPressed = true
                        didRepeat = false
                        pressToken += 1
                        let token = pressToken
                        MeniscusHaptics.shared.keyTap()
                        // Portrait callout only after 90ms hold when enabled
                        if state.showKeyCallout && !isClamshell {
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.09) {
                                if isPressed && pressToken == token {
                                    showHoldPreview = true
                                }
                            }
                        }
                        // Shift long-press 400ms -> Caps Lock
                        if case .modifier(.shift, _) = spec.role {
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.40) {
                                if isPressed && pressToken == token {
                                    state.modifiers.holdShift()
                                    MeniscusHaptics.shared.modifierToggle()
                                }
                            }
                        } else if state.keyRepeatEnabled && isRepeatableKey {
                            repeatTask?.cancel()
                            repeatTask = Task { @MainActor in
                                try? await Task.sleep(for: .milliseconds(420))
                                while !Task.isCancelled && isPressed && activeFlick == nil {
                                    didRepeat = true
                                    emitPrimaryTap()
                                    try? await Task.sleep(for: .milliseconds(65))
                                }
                            }
                        }
                    }
                    let nextFlick = resolvedFlick(translation: value.translation)
                    if nextFlick != nil {
                        repeatTask?.cancel()
                        repeatTask = nil
                    }
                    activeFlick = nextFlick
                }
                .onEnded { value in
                    let flick = resolvedFlick(translation: value.translation)
                    let repeated = didRepeat
                    repeatTask?.cancel()
                    repeatTask = nil
                    isPressed = false
                    showHoldPreview = false
                    activeFlick = nil
                    didRepeat = false
                    if !repeated {
                        handleRelease(flick: flick, translation: value.translation)
                    }
                }
        )
        .onDisappear {
            repeatTask?.cancel()
            repeatTask = nil
        }
        .accessibilityAddTraits(.isKeyboardKey)
    }

    private var isRepeatableKey: Bool {
        switch spec.role {
        case .alpha, .dual, .space:
            return true
        case .special(let key, _, _, _):
            return key == "Backspace" || key == "Delete" || key.hasPrefix("Arrow")
        default:
            return false
        }
    }

    private func emitPrimaryTap() {
        switch spec.role {
        case .alpha(let lower, let upper, let code):
            state.emitKey(key: state.modifiers.isShifted ? upper : lower, code: code, mode: mode, handler: onOutput)
        case .dual(let primary, let shifted, let code):
            state.emitKey(key: state.modifiers.isShifted ? shifted : primary, code: code, mode: mode, handler: onOutput)
        case .space:
            state.emitKey(key: " ", code: "Space", mode: mode, handler: onOutput)
        case .special(let key, let code, _, _):
            state.emitKey(key: key, code: code, mode: mode, handler: onOutput)
        default:
            break
        }
    }

    @ViewBuilder
    private var keyLegend: some View {
        let shifted = state.modifiers.isShifted
        let fnOn = state.modifiers.isActive(.function)

        switch spec.role {
        case .alpha(let lower, let upper, _):
            let display = (isClamshell && state.hardwareUppercaseClamshell) ? upper : (shifted ? upper : lower)
            Text(display)
                .font(isClamshell ? Type.keyAlphaClamshell : Type.keyAlphaPortrait)
                .foregroundStyle(inkPrimary)

        case .dual(let primary, let shiftedGlyph, _):
            if primary == shiftedGlyph {
                Text(primary)
                    .font(isClamshell ? Type.keyNumPrimaryClamshell : Type.keyNumPrimaryPortrait)
                    .foregroundStyle(inkPrimary)
            } else {
                // Dual-legend stacked: top primary (94%), bottom shifted (44%); inverts when Shift is on!
                VStack(spacing: isClamshell ? 0.5 : 1) {
                    Text(primary)
                        .font(isClamshell ? Type.keyNumPrimaryClamshell : Type.keyNumPrimaryPortrait)
                        .foregroundStyle(shifted ? inkSecondary : inkPrimary)
                    Text(shiftedGlyph)
                        .font(isClamshell ? Type.keyNumSubClamshell : Type.keyNumSubPortrait)
                        .foregroundStyle(shifted ? inkPrimary : inkSecondary)
                }
            }

        case .modifier(let kind, let compactLabel):
            let text = compactLabel ?? kind.symbol
            Text(text)
                .font(text.count > 2 ? (isClamshell ? Type.keyWordClamshell : Type.keyWordPortrait) : .system(size: isClamshell ? 14 : 15, weight: .medium, design: .rounded))
                .foregroundStyle(inkModifier)
                .lineLimit(1)
                .minimumScaleFactor(0.62)
                .padding(.horizontal, text.count > 2 ? 3 : 0)

        case .space(let label):
            if !label.isEmpty {
                Text(label)
                    .font(Type.keyWordPortrait)
                    .foregroundStyle(inkModifier)
            } else {
                Color.clear
            }

        case .special(_, _, let label, let symbol):
            if let symbol, !isClamshell {
                Image(systemName: symbol)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(inkModifier)
            } else {
                Text(label)
                    .font(label.count > 2 ? (isClamshell ? Type.keyWordClamshell : Type.keyWordPortrait) : .system(size: 14, weight: .medium, design: .rounded))
                    .foregroundStyle(inkModifier)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            }

        case .media(let symbol, let fnLabel, _, _):
            if fnOn {
                Text(fnLabel)
                    .font(.system(size: 10.5, weight: .semibold, design: .rounded))
                    .foregroundStyle(inkModifier)
            } else {
                Image(systemName: symbol)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(inkModifier)
            }

        case .layerToggle(let label):
            Text(label)
                .font(Type.keyWordPortrait)
                .foregroundStyle(inkModifier)

        case .arrowCluster:
            EmptyView()
        }
    }

    private var cornerFlickHints: some View {
        ZStack {
            if let nw = spec.flicks[.nw] {
                Text(nw).font(Type.keyFlick).foregroundStyle(inkSecondary.opacity(0.8))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .padding(.leading, 3).padding(.top, 1.5)
            }
            if let ne = spec.flicks[.ne] {
                Text(ne).font(Type.keyFlick).foregroundStyle(inkSecondary.opacity(0.8))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                    .padding(.trailing, 3).padding(.top, 1.5)
            }
            if let sw = spec.flicks[.sw] {
                Text(sw).font(Type.keyFlick).foregroundStyle(inkSecondary.opacity(0.8))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                    .padding(.leading, 3).padding(.bottom, 1.5)
            }
            if let se = spec.flicks[.se] {
                Text(se).font(Type.keyFlick).foregroundStyle(inkSecondary.opacity(0.8))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                    .padding(.trailing, 3).padding(.bottom, 1.5)
            }
        }
        .allowsHitTesting(false)
    }

    private var primaryPreviewLabel: String {
        switch spec.role {
        case .alpha(let l, let u, _): return state.modifiers.isShifted ? u : l
        case .dual(let p, let s, _): return state.modifiers.isShifted ? s : p
        case .modifier(let k, let c): return c ?? k.symbol
        case .space: return "␣"
        case .special(_, _, let l, _): return l
        case .media(_, let fn, _, _): return fn
        case .layerToggle(let l): return l
        case .arrowCluster: return ""
        }
    }

    private func resolvedFlick(translation: CGSize) -> String? {
        let dist = hypot(translation.width, translation.height)
        guard dist >= 18 else { return nil }

        // Spacebar 4-way arrow glide
        if case .space = spec.role {
            let fn = state.modifiers.isActive(.function)
            if abs(translation.width) > abs(translation.height) {
                return translation.width < 0 ? (fn ? "↖" : "←") : (fn ? "↘" : "→")
            } else {
                return translation.height < 0 ? (fn ? "⇞" : "↑") : (fn ? "⇟" : "↓")
            }
        }

        // Row 1 dual-legend flick down types bottom shifted symbol directly!
        if case .dual(_, let shifted, _) = spec.role, translation.height > 18, abs(translation.width) < 22 {
            return shifted
        }

        guard !spec.flicks.isEmpty else { return nil }
        let dir: FlickDirection
        if translation.width < 0 && translation.height < 0 { dir = .nw }
        else if translation.width >= 0 && translation.height < 0 { dir = .ne }
        else if translation.width < 0 && translation.height >= 0 { dir = .sw }
        else { dir = .se }
        return spec.flicks[dir]
    }

    private func handleRelease(flick: String?, translation: CGSize) {
        if let flick {
            // Special flicks
            switch flick {
            case "123", "#+=":
                state.toggleLayer()
                return
            case "fn":
                state.modifiers.tap(.function)
                MeniscusHaptics.shared.modifierToggle()
                return
            case "⌄":
                onOutput(.dismissKeyboard)
                return
            case "⎋":
                state.emitKey(key: "Escape", code: "Escape", mode: mode, handler: onOutput)
                return
            case "←": state.emitKey(key: "ArrowLeft", code: "ArrowLeft", mode: mode, handler: onOutput); return
            case "→": state.emitKey(key: "ArrowRight", code: "ArrowRight", mode: mode, handler: onOutput); return
            case "↑": state.emitKey(key: "ArrowUp", code: "ArrowUp", mode: mode, handler: onOutput); return
            case "↓": state.emitKey(key: "ArrowDown", code: "ArrowDown", mode: mode, handler: onOutput); return
            case "↖": state.emitKey(key: "Home", code: "Home", mode: mode, handler: onOutput); return
            case "↘": state.emitKey(key: "End", code: "End", mode: mode, handler: onOutput); return
            case "⇞": state.emitKey(key: "PageUp", code: "PageUp", mode: mode, handler: onOutput); return
            case "⇟": state.emitKey(key: "PageDown", code: "PageDown", mode: mode, handler: onOutput); return
            default:
                state.emitKey(key: flick, code: "KeyFlick", mode: mode, handler: onOutput)
                return
            }
        }

        switch spec.role {
        case .alpha(let lower, let upper, let code):
            let out = state.modifiers.isShifted ? upper : lower
            state.emitKey(key: out, code: code, mode: mode, handler: onOutput)

        case .dual(let primary, let shifted, let code):
            let out = state.modifiers.isShifted ? shifted : primary
            state.emitKey(key: out, code: code, mode: mode, handler: onOutput)

        case .modifier(let kind, _):
            MeniscusHaptics.shared.modifierToggle()
            state.modifiers.tap(kind)

        case .space:
            state.emitKey(key: " ", code: "Space", mode: mode, handler: onOutput)

        case .special(let key, let code, _, _):
            state.emitKey(key: key, code: code, mode: mode, handler: onOutput)

        case .media(_, _, let mediaAction, let fnKey):
            if state.modifiers.isActive(.function) {
                state.emitKey(key: fnKey, code: fnKey, mode: mode, handler: onOutput)
            } else {
                onOutput(.desktopMedia(action: mediaAction))
            }

        case .layerToggle:
            state.toggleLayer()

        case .arrowCluster:
            break
        }
    }
}

// MARK: - Clamshell Row 5 Half-Height Inverted-T Arrow Cluster (Section 3.3)

private struct InvertedTArrowCluster: View {
    let width: CGFloat
    let height: CGFloat
    let gap: CGFloat
    let mode: KeyDeckMode
    @ObservedObject var state: KeyDeckState
    let onOutput: (KeyDeckOutputEvent) -> Void

    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let colW = max(16, (width - gap * 2) / 3)
        let halfH = max(14, (height - 2.5) / 2)
        HStack(alignment: .bottom, spacing: gap) {
            arrowCap("←", key: "ArrowLeft", code: "ArrowLeft", w: colW, h: halfH)
            VStack(spacing: 2.5) {
                arrowCap("↑", key: "ArrowUp", code: "ArrowUp", w: colW, h: halfH)
                arrowCap("↓", key: "ArrowDown", code: "ArrowDown", w: colW, h: halfH)
            }
            arrowCap("→", key: "ArrowRight", code: "ArrowRight", w: colW, h: halfH)
        }
        .frame(width: width, height: height, alignment: .bottom)
    }

    private func arrowCap(_ glyph: String, key: String, code: String, w: CGFloat, h: CGFloat) -> some View {
        ArrowMiniKey(glyph: glyph, width: w, height: h) {
            MeniscusHaptics.shared.keyTap()
            state.emitKey(key: key, code: code, mode: mode, handler: onOutput)
        }
    }
}

private struct ArrowMiniKey: View {
    let glyph: String
    let width: CGFloat
    let height: CGFloat
    let action: () -> Void
    @Environment(\.colorScheme) private var scheme
    @State private var pressed = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 5.5, style: .continuous)
        Text(glyph)
            .font(.system(size: 11, weight: .semibold, design: .rounded))
            .foregroundStyle(pressed ? Color.white : MeniscusPalette.keyLegendModifier(scheme))
            .frame(width: width, height: height)
            .background(
                shape.fill(pressed ? MeniscusPalette.keyPressedGlow(scheme) : MeniscusPalette.keyModFill(scheme))
            )
            .overlay(shape.strokeBorder(MeniscusPalette.keyRim(scheme), lineWidth: 0.5))
            .shadow(color: pressed ? Tone.keyPressedGlow.opacity(0.68) : .clear, radius: 10)
            .scaleEffect(pressed ? 0.95 : 1)
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { _ in if !pressed { pressed = true } }
                    .onEnded { _ in
                        pressed = false
                        action()
                    }
            )
    }
}

// MARK: - Dictation History Sheet

public struct DictationHistorySheet: View {
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var onSelect: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    public init(speech: KeyDeckSpeechEngine, onSelect: @escaping (String) -> Void) {
        self.speech = speech
        self.onSelect = onSelect
    }

    public var body: some View {
        NavigationStack {
            List {
                if speech.history.isEmpty {
                    ContentUnavailableView("No Dictation History", systemImage: "mic.slash", description: Text("Your recent on-device dictations appear here so you can re-type any phrase onto your Mac."))
                } else {
                    ForEach(speech.history) { entry in
                        Button {
                            onSelect(entry.text)
                            dismiss()
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(entry.text)
                                    .font(.system(size: 14))
                                    .foregroundStyle(.primary)
                                HStack {
                                    Text(entry.language)
                                    Text("·")
                                    Text(entry.at, style: .relative)
                                    Spacer()
                                    Label("Type on Mac", systemImage: "arrow.up.right.square")
                                        .foregroundStyle(Tone.working)
                                }
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(.secondary)
                            }
                            .padding(.vertical, 3)
                        }
                    }
                }
            }
            .navigationTitle("Dictation History")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
